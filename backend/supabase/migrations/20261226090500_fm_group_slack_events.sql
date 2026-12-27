begin;

drop function public.fm_group_connector_slack_uninstall(text,timestamptz);

create table fm_private.group_slack_events (
  event_id text primary key check (length(event_id) between 1 and 128),
  processed_at timestamptz not null default clock_timestamp()
);
create index group_slack_events_time on fm_private.group_slack_events(processed_at);
alter table fm_private.group_slack_events enable row level security;
revoke all on fm_private.group_slack_events from public, anon, authenticated, service_role;

create function public.fm_group_connector_slack_event_targets(
  p_workspace_id text, p_event_id text, p_bot_user_ids text[]
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if exists (select from fm_private.group_slack_events where event_id = p_event_id) then return null; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('group_id',c.group_id,'revision',c.revision,'token_cipher',t.token_cipher)), '[]')
    from public.fm_group_connector_connections c join fm_private.group_connector_tokens t using (group_id,provider)
    where c.provider = 'slack' and c.workspace_id = p_workspace_id and c.disabled_at is null
      and (p_bot_user_ids is null or c.bot_user_id = any(p_bot_user_ids))
  );
end $$;

create function public.fm_group_connector_slack_uninstall(
  p_workspace_id text, p_event_id text, p_revoked jsonb
) returns void language plpgsql security definer set search_path = '' as $$
declare target record;
begin
  delete from fm_private.group_slack_events where processed_at < statement_timestamp() - interval '1 day';
  insert into fm_private.group_slack_events(event_id) values (p_event_id) on conflict do nothing;
  if not found then return; end if;

  for target in
    select c.group_id, c.revision from public.fm_group_connector_connections c
      join jsonb_to_recordset(p_revoked) as r(group_id uuid, revision bigint) using (group_id,revision)
      where c.provider = 'slack' and c.workspace_id = p_workspace_id and c.disabled_at is null order by c.group_id
  loop
    perform public.fm_group_connector_disable(target.group_id,'slack',target.revision);
  end loop;
end $$;

revoke all on function public.fm_group_connector_slack_event_targets(text,text,text[]),
  public.fm_group_connector_slack_uninstall(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.fm_group_connector_slack_event_targets(text,text,text[]),
  public.fm_group_connector_slack_uninstall(text,text,jsonb) to service_role;

commit;
