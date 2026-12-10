begin;

create table public.fm_group_slack_connections (
  group_id uuid primary key references public.fm_group_groups on delete cascade,
  workspace_id text not null,
  workspace_name text not null,
  bot_user_id text not null,
  channel_id text check (channel_id ~ '^[CG][A-Z0-9]+$'),
  channel_name text,
  installed_by uuid references auth.users on delete set null,
  updated_at timestamptz not null default now(),
  check ((channel_id is null) = (channel_name is null))
);
alter table public.fm_group_slack_connections enable row level security;
revoke all on public.fm_group_slack_connections from public, anon, authenticated;
grant select on public.fm_group_slack_connections to authenticated;
create policy member_read on public.fm_group_slack_connections for select to authenticated
  using (public.fm_group_role(group_id) is not null);

create table fm_private.group_slack_tokens (
  group_id uuid primary key references public.fm_group_slack_connections on delete cascade,
  token_cipher text not null
);
create table fm_private.group_slack_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  group_id uuid not null references public.fm_group_groups on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  expires_at timestamptz not null
);
alter table fm_private.group_slack_tokens enable row level security;
alter table fm_private.group_slack_states enable row level security;
revoke all on fm_private.group_slack_tokens, fm_private.group_slack_states from public, anon, authenticated;

-- 所属の変更と同じ順でグループをロックし、停止・解除と導入を直列化する。
create function fm_private.lock_slack_owner(p_group_id uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id for update;
  if public.fm_group_role(p_group_id, true) is distinct from 'owner' then raise insufficient_privilege; end if;
end $$;
revoke all on function fm_private.lock_slack_owner(uuid) from public, anon, authenticated;

create function public.fm_group_slack_begin(p_group_id uuid, p_state_hash text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_slack_owner(p_group_id);
  delete from fm_private.group_slack_states where group_id = p_group_id and expires_at <= clock_timestamp();
  insert into fm_private.group_slack_states values
    (p_state_hash, p_group_id, fm_private.group_user_id(), clock_timestamp() + interval '10 minutes');
end $$;

-- Worker が Slack に code を渡す前に state を確かめ、暗号化の AAD に使う group_id を得る。
create function public.fm_group_slack_state_group(p_state_hash text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid;
begin
  select group_id into gid from fm_private.group_slack_states
    where state_hash = p_state_hash and user_id = fm_private.group_user_id() and expires_at > clock_timestamp();
  if gid is null or public.fm_group_role(gid, true) is distinct from 'owner' then raise insufficient_privilege; end if;
  return gid;
end $$;

create function public.fm_group_slack_complete(p_state_hash text, p_workspace_id text, p_workspace_name text,
    p_bot_user_id text, p_token_cipher text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare gid uuid := public.fm_group_slack_state_group(p_state_hash);
begin
  perform fm_private.lock_slack_owner(gid);
  delete from fm_private.group_slack_states where state_hash = p_state_hash and group_id = gid
    and user_id = fm_private.group_user_id() and expires_at > clock_timestamp();
  if not found then raise insufficient_privilege; end if;
  insert into public.fm_group_slack_connections (group_id, workspace_id, workspace_name, bot_user_id, installed_by)
    values (gid, p_workspace_id, p_workspace_name, p_bot_user_id, fm_private.group_user_id())
    on conflict (group_id) do update set workspace_id = excluded.workspace_id, workspace_name = excluded.workspace_name,
      bot_user_id = excluded.bot_user_id, installed_by = excluded.installed_by, updated_at = clock_timestamp(),
      channel_id = null, channel_name = null;
  insert into fm_private.group_slack_tokens values (gid, p_token_cipher)
    on conflict (group_id) do update set token_cipher = excluded.token_cipher;
  return gid;
end $$;

create function public.fm_group_slack_set_channel(p_group_id uuid, p_channel_id text, p_channel_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_slack_owner(p_group_id);
  update public.fm_group_slack_connections set channel_id = p_channel_id, channel_name = p_channel_name,
    updated_at = clock_timestamp() where group_id = p_group_id;
  if not found then raise sqlstate 'PT409' using message = 'slack not connected'; end if;
end $$;

create function public.fm_group_slack_disconnect(p_group_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_slack_owner(p_group_id);
  delete from fm_private.group_slack_states where group_id = p_group_id;
  delete from public.fm_group_slack_connections where group_id = p_group_id;
end $$;

create function public.fm_group_slack_token(p_group_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  return (select token_cipher from fm_private.group_slack_tokens where group_id = p_group_id);
end $$;

revoke all on function public.fm_group_slack_begin(uuid,text), public.fm_group_slack_state_group(text),
  public.fm_group_slack_complete(text,text,text,text,text), public.fm_group_slack_set_channel(uuid,text,text),
  public.fm_group_slack_disconnect(uuid), public.fm_group_slack_token(uuid) from public, anon, authenticated;
grant execute on function public.fm_group_slack_begin(uuid,text), public.fm_group_slack_state_group(text),
  public.fm_group_slack_complete(text,text,text,text,text), public.fm_group_slack_set_channel(uuid,text,text),
  public.fm_group_slack_disconnect(uuid), public.fm_group_slack_token(uuid) to authenticated;

commit;
