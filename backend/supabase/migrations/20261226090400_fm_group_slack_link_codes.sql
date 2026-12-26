begin;

drop function public.fm_group_connector_slack_link(uuid,text);
delete from fm_private.group_slack_members where user_id is null;
alter table fm_private.group_slack_members
  drop constraint group_slack_members_pkey,
  drop constraint group_slack_members_group_id_user_id_key,
  drop constraint group_slack_members_check,
  alter column user_id set not null;
alter table fm_private.group_slack_members
  alter column slack_user_id drop not null,
  add primary key (group_id, user_id),
  add unique (group_id, slack_user_id),
  add check ((slack_user_id is null) = (code_hash is not null) and (code_hash is null) = (expires_at is null));

create or replace function fm_private.remove_slack_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'fm_group_memberships' then
    delete from fm_private.group_slack_members where group_id = old.group_id and user_id = old.user_id;
  else
    delete from fm_private.group_slack_members where group_id = old.group_id
      and (slack_user_id is null or new.disabled_at is not null or new.workspace_id <> old.workspace_id);
  end if;
  return new;
end $$;

create table fm_private.group_slack_link_failures (
  workspace_id text not null,
  slack_user_id text not null,
  failures int not null check (failures between 1 and 5),
  expires_at timestamptz not null,
  primary key (workspace_id, slack_user_id)
);
create index group_slack_link_failures_expiry on fm_private.group_slack_link_failures(expires_at);
alter table fm_private.group_slack_link_failures enable row level security;
revoke all on fm_private.group_slack_link_failures from public, anon, authenticated, service_role;

create function public.fm_group_connector_slack_linked(p_group_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.fm_group_role(p_group_id) is null then raise insufficient_privilege; end if;
  return exists (select from fm_private.group_slack_members where group_id = p_group_id
    and user_id = fm_private.group_user_id() and slack_user_id is not null);
end $$;

create function public.fm_group_connector_slack_link(p_group_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  bytes bytea := extensions.gen_random_bytes(10);
  code text;
  expiry timestamptz;
begin
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id) is null then raise insufficient_privilege; end if;
  if public.fm_group_role(p_group_id,true) is null or not exists (
    select from public.fm_group_connector_connections where group_id = p_group_id and provider = 'slack' and disabled_at is null
  ) then return '{"error":"slack_not_connected"}'; end if;
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',1 + get_byte(bytes,i) % 32,1),'' order by i)
    into code from generate_series(0,9) i;
  expiry := clock_timestamp() + interval '10 minutes';
  insert into fm_private.group_slack_members as member (group_id, user_id, code_hash, expires_at)
    values (p_group_id, actor, encode(sha256(convert_to(code,'UTF8')),'hex'), expiry)
    on conflict (group_id,user_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at
      where member.slack_user_id is null;
  if not found then return '{"error":"slack_already_linked"}'; end if;
  return jsonb_build_object('code',code,'expires_at',expiry);
end $$;

create function public.fm_group_connector_slack_unlink(p_group_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := fm_private.group_user_id();
begin
  if actor is null then raise insufficient_privilege; end if;
  delete from fm_private.group_slack_members where group_id = p_group_id and user_id = actor;
end $$;

create function public.fm_group_connector_slack_accept(p_workspace_id text, p_slack_user_id text, p_code_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare grp uuid;
begin
  delete from fm_private.group_slack_link_failures where expires_at <= statement_timestamp();
  insert into fm_private.group_slack_link_failures as f (workspace_id,slack_user_id,failures,expires_at)
    values (p_workspace_id,p_slack_user_id,1,clock_timestamp() + interval '10 minutes')
    on conflict (workspace_id,slack_user_id) do update set failures = f.failures + 1, expires_at = excluded.expires_at
      where f.failures < 5;
  if not found then return 'limited'; end if;

  select g.id into grp from fm_private.group_slack_members s join public.fm_group_groups g on g.id = s.group_id
    where s.code_hash = p_code_hash and g.status = 'active' for share of g;
  if not found then return 'invalid'; end if;
  update fm_private.group_slack_members s set slack_user_id = p_slack_user_id, code_hash = null, expires_at = null
    where s.group_id = grp and s.code_hash = p_code_hash and s.expires_at > clock_timestamp()
      and exists (select from public.fm_group_connector_connections where group_id = grp
        and provider = 'slack' and workspace_id = p_workspace_id and disabled_at is null)
      and exists (select from public.fm_group_memberships where group_id = grp and user_id = s.user_id and status = 'active')
      and not exists (select from fm_private.group_slack_members where group_id = grp and slack_user_id = p_slack_user_id);
  if not found then return 'invalid'; end if;
  delete from fm_private.group_slack_link_failures where workspace_id = p_workspace_id and slack_user_id = p_slack_user_id;
  return 'linked';
end $$;

revoke all on function public.fm_group_connector_slack_linked(uuid), public.fm_group_connector_slack_link(uuid),
  public.fm_group_connector_slack_unlink(uuid), public.fm_group_connector_slack_accept(text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_group_connector_slack_linked(uuid), public.fm_group_connector_slack_link(uuid),
  public.fm_group_connector_slack_unlink(uuid) to authenticated;
grant execute on function public.fm_group_connector_slack_accept(text,text,text) to service_role;

commit;
