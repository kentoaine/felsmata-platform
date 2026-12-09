begin;

create function fm_private.group_user_id() returns uuid
language sql stable set search_path = '' as $$
  select case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end
$$;
revoke all on function fm_private.group_user_id() from public, anon;
grant execute on function fm_private.group_user_id() to authenticated;

create or replace function public.fm_group_role(p_group_id uuid, p_write boolean default false) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.fm_group_memberships m join public.fm_group_groups g on g.id = m.group_id
  where g.id = p_group_id and m.user_id = (select fm_private.group_user_id()) and m.status = 'active'
    and (not p_write or g.status = 'active')
$$;

create or replace function public.fm_group_create(p_group_id uuid, p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare actor uuid := fm_private.group_user_id();
begin
  if actor is null then raise insufficient_privilege; end if;
  insert into public.fm_group_groups (id, name, created_by) values (p_group_id, p_name, actor)
    on conflict (id) do nothing;
  if found then
    insert into public.fm_group_memberships (group_id, user_id, role, status, joined_at)
      values (p_group_id, actor, 'owner', 'active', now());
  elsif not exists (select from public.fm_group_groups where id = p_group_id and created_by = actor) then
    raise insufficient_privilege;
  end if;
  return p_group_id;
end $$;

-- 旧招待には発行日時がない。移行日時を基準に、残りの有効期間が30日を超えるものだけを短縮する。
alter table public.fm_group_invites add column created_at timestamptz not null default now();
update public.fm_group_invites set expires_at = created_at + 30 * interval '24 hours'
  where expires_at > created_at + 30 * interval '24 hours';
alter table public.fm_group_invites add constraint fm_group_invite_expiry_limit
  check (expires_at <= created_at + 30 * interval '24 hours');
drop policy owner_issue on public.fm_group_invites;
revoke insert on public.fm_group_invites from authenticated;

-- TODO(Q17): HTTP の発行経路と平文リンクの配布方法は未決。
create function public.fm_group_issue_invite(p_group_id uuid, p_ttl interval default '7 days') returns text
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  issued_at timestamptz;
  expiry timestamptz;
  token text;
begin
  perform from public.fm_group_groups where id = p_group_id and status = 'active' for update;
  if not found or public.fm_group_role(p_group_id, true) is distinct from 'owner' then raise insufficient_privilege; end if;
  if p_ttl is null or p_ttl <= interval '0' or p_ttl > interval '30 days' then raise invalid_parameter_value; end if;
  issued_at := clock_timestamp();
  expiry := issued_at + p_ttl;
  -- 月を含む interval の実際の日数は発行日によって変わる。
  if expiry <= issued_at or expiry > issued_at + interval '30 days' then raise invalid_parameter_value; end if;
  token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.fm_group_invites (group_id, token_hash, created_at, expires_at)
    values (p_group_id, encode(sha256(convert_to(token, 'UTF8')), 'hex'), issued_at, expiry);
  return token;
end $$;

-- 文字列で定義された関数からの呼び出しは DROP RESTRICT の依存検査に含まれない。
do $$
begin
  if exists (select from pg_catalog.pg_proc where oid <> 'public.fm_group_accept_invite(text)'::regprocedure
      and prosrc ~* '\mfm_group_accept_invite"?\s*\(') then
    raise dependent_objects_still_exist using message = 'fm_group_accept_invite has a database caller';
  end if;
end $$;
drop function public.fm_group_accept_invite(text) restrict;
create function public.fm_group_accept_invite(p_token text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  invite_id uuid;
  invite public.fm_group_invites;
  result text;
begin
  if actor is null then raise insufficient_privilege; end if;
  select v.id into invite_id from public.fm_group_groups g join public.fm_group_invites v on v.group_id = g.id
    where v.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and g.status = 'active' for update of g;
  if not found then raise insufficient_privilege; end if;
  select * into invite from public.fm_group_invites where id = invite_id for share;
  if not found or invite.revoked_at is not null then raise insufficient_privilege using message = 'invite revoked'; end if;
  if invite.expires_at <= clock_timestamp() then raise insufficient_privilege using message = 'invite expired'; end if;
  -- TODO(Q6): 利用回数と承認モードは未決。再参加も承認を待つ。
  insert into public.fm_group_memberships as m (group_id, user_id, role, status)
    values (invite.group_id, actor, 'member', 'pending') on conflict (group_id, user_id)
    do update set status = case when m.status = 'active' then 'active' else 'pending' end
    returning status into result;
  return result;
end $$;
revoke all on function public.fm_group_accept_invite(text), public.fm_group_issue_invite(uuid, interval) from public, anon;
grant execute on function public.fm_group_accept_invite(text), public.fm_group_issue_invite(uuid, interval) to authenticated;

alter table public.fm_group_task_types
  add constraint fm_group_type_name_length check (char_length(name) between 1 and 40),
  add constraint fm_group_type_color check (color_token in ('lavender', 'blue', 'action', 'text-2', 'magenta'));

-- 所属の状態変更と役割変更は、どちらも参加処理と同じ順番でロックする。
drop function public.fm_group_set_membership(uuid, uuid, text, text);
create function public.fm_group_set_membership(p_group_id uuid, p_user_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  m public.fm_group_memberships;
  allowed boolean;
begin
  perform from public.fm_group_groups where id = p_group_id for update;
  select * into m from public.fm_group_memberships where group_id = p_group_id and user_id = p_user_id for update;
  if not found then raise insufficient_privilege; end if;
  allowed := case p_status
    when 'left' then m.user_id = fm_private.group_user_id() and m.status = 'active'
    -- TODO(Q15): 停止後の取り外し可否は、読み取りの保持期間と合わせて決める。
    when 'removed' then public.fm_group_role(p_group_id, true) = 'owner'
    when 'active' then public.fm_group_role(p_group_id, true) = 'owner' and m.status in ('active', 'pending')
    else false end;
  if allowed is not true then raise insufficient_privilege; end if;
  if p_status = 'active' and m.status = 'active' then return; end if;
  update public.fm_group_memberships set status = p_status, role = 'member',
    joined_at = case when p_status = 'active' then now() else joined_at end,
    left_at = case when p_status <> 'active' then now() end
    where group_id = p_group_id and user_id = p_user_id;
end $$;

create or replace function public.fm_group_approve_membership(p_group_id uuid, p_user_id uuid) returns void
language sql security invoker set search_path = '' as $$
  select public.fm_group_set_membership(p_group_id, p_user_id, 'active')
$$;

create function public.fm_group_set_role(p_group_id uuid, p_user_id uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id for update;
  if public.fm_group_role(p_group_id, true) is distinct from 'owner' then raise insufficient_privilege; end if;
  update public.fm_group_memberships set role = p_role
    where group_id = p_group_id and user_id = p_user_id and status = 'active';
  if not found then raise insufficient_privilege; end if;
end $$;

revoke all on function public.fm_group_set_membership(uuid, uuid, text), public.fm_group_approve_membership(uuid, uuid),
  public.fm_group_set_role(uuid, uuid, text) from public, anon;
grant execute on function public.fm_group_set_membership(uuid, uuid, text), public.fm_group_approve_membership(uuid, uuid),
  public.fm_group_set_role(uuid, uuid, text) to authenticated;

alter policy member_read on public.fm_group_memberships using (
  case public.fm_group_role(group_id)
    when 'owner' then true
    when 'member' then status = 'active'
    else user_id = (select fm_private.group_user_id()) end
);

commit;
