create table public.fm_group_groups (
  id uuid primary key,
  name text not null check (char_length(name) between 1 and 40 and btrim(name) <> ''),
  created_by uuid references auth.users on delete set null,
  status text not null default 'active' check (status in ('active','stopped')),
  created_at timestamptz not null default now()
);
create table public.fm_group_memberships (
  group_id uuid not null references public.fm_group_groups on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('owner','member')),
  status text not null check (status in ('active','pending','left','removed')),
  joined_at timestamptz, left_at timestamptz,
  primary key (group_id, user_id)
);
create index fm_group_memberships_user on public.fm_group_memberships (user_id, group_id);
-- TODO(Q17): 平文リンクを発行時に渡す経路は未決。ここにはダイジェストだけを登録する。
create table public.fm_group_invites (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.fm_group_groups on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days', revoked_at timestamptz
);
create index fm_group_invites_group on public.fm_group_invites (group_id);

create function public.fm_group_role(p_group_id uuid, p_write boolean default false) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.fm_group_memberships m join public.fm_group_groups g on g.id = m.group_id
  where g.id = p_group_id and m.user_id = (select auth.uid()) and m.status = 'active'
    and (not p_write or g.status = 'active')
$$;

create function public.fm_group_create(p_group_id uuid, p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  insert into public.fm_group_groups (id, name, created_by) values (p_group_id, p_name, auth.uid())
    on conflict (id) do nothing;
  if found then
    insert into public.fm_group_memberships (group_id, user_id, role, status, joined_at)
      values (p_group_id, auth.uid(), 'owner', 'active', now());
  elsif not exists (select from public.fm_group_groups where id = p_group_id and created_by = auth.uid()) then
    raise insufficient_privilege;
  end if;
  return p_group_id;
end $$;

create function public.fm_group_accept_invite(p_token_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  invite_id uuid;
  invite public.fm_group_invites;
  result text;
begin
  select v.id into invite_id from public.fm_group_groups g join public.fm_group_invites v on v.group_id = g.id
    where v.token_hash = p_token_hash and g.status = 'active' for update of g;
  if not found or auth.uid() is null then raise insufficient_privilege; end if;
  select * into invite from public.fm_group_invites where id = invite_id for share;
  if not found or invite.revoked_at is not null then raise insufficient_privilege using message = 'invite revoked'; end if;
  if invite.expires_at <= clock_timestamp() then raise insufficient_privilege using message = 'invite expired'; end if;
  -- TODO(Q6): 自動承認とリンクの利用回数は未決。再送時も、招待だけで所属を昇格させない。
  insert into public.fm_group_memberships as m (group_id, user_id, role, status)
    values (invite.group_id, auth.uid(), 'member', 'pending') on conflict (group_id, user_id)
    do update set status = case when m.status = 'active' then 'active' else 'pending' end
    returning status into result;
  return result;
end $$;

create function public.fm_group_set_membership(p_group_id uuid, p_user_id uuid, p_status text, p_role text default 'member')
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.fm_group_memberships;
  allowed boolean;
begin
  -- 同じグループの参加・承認・取り外し・最後の owner の判定を直列化する。
  perform from public.fm_group_groups where id = p_group_id for update;
  select * into m from public.fm_group_memberships where group_id = p_group_id and user_id = p_user_id for update;
  if not found then raise insufficient_privilege; end if;
  allowed := case p_status
    when 'left' then m.user_id = auth.uid() and m.status = 'active'
    when 'removed' then public.fm_group_role(p_group_id, true) = 'owner'
    when 'active' then public.fm_group_role(p_group_id, true) = 'owner' and m.status in ('active','pending')
    else false end;
  if allowed is not true then raise insufficient_privilege; end if;
  update public.fm_group_memberships set status = p_status,
    role = case when p_status = 'active' then p_role else 'member' end,
    joined_at = case when p_status = 'active' and m.status = 'pending' then now() else joined_at end,
    left_at = case when p_status <> 'active' then now() end where group_id = p_group_id and user_id = p_user_id;
end $$;

create function fm_private.group_owner_departed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = old.group_id and status = 'active' for update;
  if found and not exists (select from public.fm_group_memberships
      where group_id = old.group_id and role = 'owner' and status = 'active' for share) then
    if tg_op = 'UPDATE' then raise insufficient_privilege using message = 'last active owner'; end if;
    -- アカウント削除の cascade は妨げず、残ったメンバーのタスクを読み取り専用にする。
    update public.fm_group_groups set status = 'stopped' where id = old.group_id;
  end if;
  return null;
end $$;
create trigger group_owner_departed after update of role, status or delete on public.fm_group_memberships for each row
  when (old.role = 'owner' and old.status = 'active') execute function fm_private.group_owner_departed();
create function fm_private.group_stopped() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_group_invites set revoked_at = now() where group_id = new.id and revoked_at is null;
  return new;
end $$;
create trigger group_stopped after update of status on public.fm_group_groups for each row
  when (old.status <> new.status and new.status = 'stopped') execute function fm_private.group_stopped();

alter table public.fm_group_groups enable row level security;
alter table public.fm_group_memberships enable row level security;
alter table public.fm_group_invites enable row level security;
revoke all on public.fm_group_groups, public.fm_group_memberships, public.fm_group_invites from public, anon, authenticated;
grant select, update (name, status) on public.fm_group_groups to authenticated;
grant select on public.fm_group_memberships to authenticated;
grant select (id, group_id, created_by, expires_at, revoked_at), insert (group_id, token_hash, expires_at),
  update (revoked_at) on public.fm_group_invites to authenticated;
create policy member_read on public.fm_group_groups for select to authenticated using (public.fm_group_role(id) is not null);
create policy owner_update on public.fm_group_groups for update to authenticated
  using (status = 'active' and public.fm_group_role(id) = 'owner') with check (public.fm_group_role(id) = 'owner');
create policy member_read on public.fm_group_memberships for select to authenticated using (public.fm_group_role(group_id) is not null);
create policy owner_list on public.fm_group_invites for select to authenticated using (public.fm_group_role(group_id, true) = 'owner');
create policy owner_issue on public.fm_group_invites for insert to authenticated with check (public.fm_group_role(group_id, true) = 'owner');
create policy owner_revoke on public.fm_group_invites for update to authenticated
  using (public.fm_group_role(group_id, true) = 'owner') with check (public.fm_group_role(group_id, true) = 'owner' and revoked_at is not null);
revoke all on function fm_private.group_owner_departed(), fm_private.group_stopped() from public, anon, authenticated;
revoke all on function public.fm_group_role(uuid, boolean), public.fm_group_create(uuid, text),
  public.fm_group_accept_invite(text), public.fm_group_set_membership(uuid, uuid, text, text) from public, anon;
grant execute on function public.fm_group_role(uuid, boolean), public.fm_group_create(uuid, text),
  public.fm_group_accept_invite(text), public.fm_group_set_membership(uuid, uuid, text, text) to authenticated;
