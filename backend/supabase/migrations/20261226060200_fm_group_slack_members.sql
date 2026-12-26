begin;

create table fm_private.group_slack_members (
  group_id uuid not null,
  provider text not null default 'slack' check (provider = 'slack'),
  slack_user_id text not null check (slack_user_id ~ '^[UW][A-Z0-9]{1,63}$'),
  user_id uuid,
  code_hash text unique check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz,
  primary key (group_id, slack_user_id),
  unique (group_id, user_id),
  foreign key (group_id, provider) references public.fm_group_connector_connections on delete cascade,
  foreign key (group_id, user_id) references public.fm_group_memberships on delete cascade,
  check ((user_id is null) = (code_hash is not null) and (code_hash is null) = (expires_at is null))
);
alter table fm_private.group_slack_members enable row level security;
revoke all on fm_private.group_slack_members from public, anon, authenticated, service_role;

create function fm_private.remove_slack_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'fm_group_memberships' then
    delete from fm_private.group_slack_members where group_id = old.group_id and user_id = old.user_id;
  else
    delete from fm_private.group_slack_members where group_id = old.group_id
      and (user_id is null or new.disabled_at is not null or new.workspace_id <> old.workspace_id);
  end if;
  return new;
end $$;
revoke all on function fm_private.remove_slack_link() from public, anon, authenticated, service_role;
create trigger fm_group_remove_slack_member after update of status on public.fm_group_memberships
  for each row when (old.status = 'active' and new.status <> 'active') execute function fm_private.remove_slack_link();
create trigger fm_group_slack_connection_changed after update on public.fm_group_connector_connections
  for each row when (new.provider = 'slack') execute function fm_private.remove_slack_link();

create function public.fm_group_connector_slack_link(p_group_id uuid, p_code_hash text) returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := fm_private.group_user_id();
begin
  if actor is null then raise insufficient_privilege; end if;
  if p_code_hash is null then
    delete from fm_private.group_slack_members where group_id = p_group_id and user_id = actor;
    return;
  end if;
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  update fm_private.group_slack_members m set user_id = actor, code_hash = null, expires_at = null
    where m.group_id = p_group_id and m.code_hash = p_code_hash and m.user_id is null and m.expires_at > clock_timestamp()
      and exists (select from public.fm_group_connector_connections c where c.group_id = m.group_id
        and c.provider = 'slack' and c.channel_id is not null and c.disabled_at is null);
  if not found then raise sqlstate 'PT409' using message = 'invalid link'; end if;
end $$;

create function public.fm_group_connector_slack_uninstall(p_workspace_id text, p_event_at timestamptz) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.lock_connector('slack', p_workspace_id, null);
  perform from public.fm_group_groups g join public.fm_group_connector_connections c on c.group_id = g.id
    where c.provider = 'slack' and c.workspace_id = p_workspace_id and c.disabled_at is null order by g.id for update of g;
  update public.fm_group_connector_connections set disabled_at = p_event_at
    where provider = 'slack' and workspace_id = p_workspace_id and disabled_at is null and updated_at <= p_event_at;
end $$;

revoke all on function public.fm_group_connector_slack_link(uuid,text),
  public.fm_group_connector_slack_uninstall(text,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.fm_group_connector_slack_link(uuid,text) to authenticated;
grant execute on function public.fm_group_connector_slack_uninstall(text,timestamptz) to service_role;

commit;
