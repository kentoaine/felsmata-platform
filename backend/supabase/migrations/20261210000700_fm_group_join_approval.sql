begin;

alter table public.fm_group_groups add column join_approval text not null default 'none'
  check (join_approval in ('none', 'required'));

grant select (created_at) on public.fm_group_invites to authenticated;

create function public.fm_group_issue_invite_link(p_group_id uuid) returns table(id uuid, token text)
language plpgsql security definer set search_path = '' as $$
declare new_id uuid;
begin
  token := public.fm_group_issue_invite(p_group_id);
  select v.id into strict new_id from public.fm_group_invites v
    where v.group_id = p_group_id and v.token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex');
  update public.fm_group_invites v set revoked_at = now()
    where v.group_id = p_group_id and v.id <> new_id and v.revoked_at is null and v.expires_at > clock_timestamp();
  id := new_id;
  return next;
end $$;

create function public.fm_group_invite_preview(p_token text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  group_name text;
  revoked timestamptz;
  expiry timestamptz;
begin
  if fm_private.group_user_id() is null then raise insufficient_privilege; end if;
  select g.name, v.revoked_at, v.expires_at into group_name, revoked, expiry
    from public.fm_group_groups g join public.fm_group_invites v on v.group_id = g.id
    where v.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and g.status = 'active';
  if not found then raise insufficient_privilege; end if;
  if revoked is not null then raise insufficient_privilege using message = 'invite revoked'; end if;
  if expiry <= clock_timestamp() then raise insufficient_privilege using message = 'invite expired'; end if;
  return group_name;
end $$;

revoke execute on function public.fm_group_issue_invite(uuid, interval) from authenticated;
revoke all on function public.fm_group_invite_preview(text), public.fm_group_issue_invite_link(uuid) from public, anon;
grant execute on function public.fm_group_invite_preview(text), public.fm_group_issue_invite_link(uuid) to authenticated;

create or replace function public.fm_group_accept_invite(p_token text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  invite_id uuid;
  invite public.fm_group_invites;
  approval text;
  membership public.fm_group_memberships;
  result text;
begin
  if actor is null then raise insufficient_privilege; end if;
  select v.id, g.join_approval into invite_id, approval from public.fm_group_groups g join public.fm_group_invites v on v.group_id = g.id
    where v.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') and g.status = 'active' for update of g;
  if not found then raise insufficient_privilege; end if;
  select * into invite from public.fm_group_invites where id = invite_id for share;
  if not found or invite.revoked_at is not null then raise insufficient_privilege using message = 'invite revoked'; end if;
  if invite.expires_at <= clock_timestamp() then raise insufficient_privilege using message = 'invite expired'; end if;
  select * into membership from public.fm_group_memberships
    where group_id = invite.group_id and user_id = actor for update;
  if membership.status = 'active' then return 'active'; end if;
  if not exists (select from public.fm_profiles where user_id = actor and onboarded_at is not null) then
    raise insufficient_privilege using message = 'app required';
  end if;

  -- 取り外し後の再申請では left_at を承認まで残し、再送でも承認待ちを維持する。
  if membership.status = 'removed' or (membership.status = 'pending' and membership.left_at is not null) then
    update public.fm_group_memberships set status = 'pending', left_at = coalesce(membership.left_at, now())
      where group_id = invite.group_id and user_id = actor;
    return 'pending';
  end if;

  result := case when approval = 'required' then 'pending' else 'active' end;
  insert into public.fm_group_memberships (group_id, user_id, role, status, joined_at)
    values (invite.group_id, actor, 'member', result, case when result = 'active' then now() end)
    on conflict (group_id, user_id) do update
      set status = excluded.status, joined_at = excluded.joined_at, left_at = null;
  return result;
end $$;

create function public.fm_group_set_join_approval(p_group_id uuid, p_mode text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id for update;
  if public.fm_group_role(p_group_id, true) is distinct from 'owner' then raise insufficient_privilege; end if;
  if p_mode is null or p_mode not in ('none', 'required') then raise invalid_parameter_value; end if;
  update public.fm_group_groups set join_approval = p_mode where id = p_group_id;
end $$;
revoke all on function public.fm_group_set_join_approval(uuid, text) from public, anon;
grant execute on function public.fm_group_set_join_approval(uuid, text) to authenticated;

commit;
