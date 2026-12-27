begin;

alter table public.fm_group_meeting_participants add column last_slack_action_at timestamptz;

drop function public.fm_group_connector_slack_action(text,text,text,text,uuid,timestamptz,text);

create function public.fm_group_connector_slack_action(
  p_workspace_id text, p_channel_id text, p_slack_user_id text, p_action text, p_reference uuid,
  p_action_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  grp uuid;
  target_revision bigint;
  actor uuid;
  sent public.fm_muripo_sends;
  req public.fm_group_task_requests;
  response text;
  unavailable constant jsonb := '{"status":"unavailable"}';
begin
  if p_action = 'command' then
    select (array_agg(c.group_id))[1], max(c.revision) into grp, target_revision
      from public.fm_group_connector_connections c join public.fm_group_groups g on g.id = c.group_id
      where c.provider = 'slack' and c.workspace_id = p_workspace_id and c.channel_id = p_channel_id
        and c.disabled_at is null and g.status = 'active' having count(*) = 1;
  elsif p_action in ('meeting_ack','meeting_alternative') then
    if p_action_at is null or not isfinite(p_action_at) then return unavailable; end if;
    select * into sent from public.fm_muripo_sends where provider = 'slack' and action_id = p_reference
      and (result in ('sent','unknown') or (result = 'sending' and fm_private.send_stalled(created_at)));
    grp := sent.meeting_group_id;
    target_revision := sent.connector_revision;
  elsif p_action in ('task_accept','task_decline') then
    select * into req from public.fm_group_task_requests where notice_id = p_reference and status = 'pending';
    grp := req.group_id;
    target_revision := (req.notice_revisions->>'slack')::bigint;
  else
    return unavailable;
  end if;

  perform from public.fm_group_groups where id = grp and status = 'active' for share;
  if not found or not exists (select from public.fm_group_connector_connections where group_id = grp
    and provider = 'slack' and workspace_id = p_workspace_id and channel_id = p_channel_id
    and disabled_at is null and revision = target_revision) then return unavailable; end if;

  if sent.result in ('sending','unknown') then
    update public.fm_muripo_sends set result = 'sent'
      where action_id = p_reference and meeting_group_id = grp and result in ('sending','unknown');
    if not found and not exists (select from public.fm_muripo_sends
      where action_id = p_reference and meeting_group_id = grp and result = 'sent') then return unavailable; end if;
  end if;

  select s.user_id into actor from fm_private.group_slack_members s
    join public.fm_group_memberships m on m.group_id = s.group_id and m.user_id = s.user_id
    where s.group_id = grp and s.slack_user_id = p_slack_user_id and m.status = 'active' for share of s;
  if actor is null then
    return jsonb_build_object('status','link','group_id',grp);
  end if;
  if p_action = 'command' then return jsonb_build_object('status','connected','group_id',grp); end if;
  if p_action in ('meeting_ack','meeting_alternative') then
    response := case p_action when 'meeting_ack' then 'attending' else 'async' end;
    update public.fm_group_meeting_participants p set attendance = response, last_slack_action_at = p_action_at
      from public.fm_group_meetings m
      where p.group_id = grp and p.meeting_id = sent.meeting_id and p.user_id = actor and actor <> sent.user_id
        and (p.last_slack_action_at is null or p.last_slack_action_at < p_action_at)
        and m.group_id = grp and m.id = p.meeting_id
        and m.end_at > clock_timestamp() and m.updated_at = sent.meeting_version;
    if not found then return unavailable; end if;
  else
    if req.user_id is distinct from actor then return unavailable; end if;
    response := fm_private.resolve_task_request(grp, req.task_id, req.id,
      case p_action when 'task_accept' then 'accepted' else 'declined' end, actor, p_reference);
  end if;
  return jsonb_build_object('status',response);
end $$;

revoke all on function public.fm_group_connector_slack_action(text,text,text,text,uuid,timestamptz)
  from public, anon, authenticated;
grant execute on function public.fm_group_connector_slack_action(text,text,text,text,uuid,timestamptz) to service_role;

commit;
