begin;

create function fm_private.lock_request_task(p_group_id uuid, p_task_id uuid, p_actor uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform from public.fm_group_groups where id = p_group_id and status = 'active' for share;
  if not found or not exists (select from public.fm_group_memberships
    where group_id = p_group_id and user_id = p_actor and status = 'active') then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_group_assign_task:' || p_group_id::text || ':' || p_task_id::text, 0));
  perform from public.fm_group_tasks where id = p_task_id and group_id = p_group_id
    and scope = 'team' and status in ('todo','doing') for update;
  if not found or exists (select from public.fm_group_task_assignments where task_id = p_task_id) then
    raise sqlstate 'PT409' using message = 'task no longer available';
  end if;
end $$;

create or replace function fm_private.lock_request_task(p_group_id uuid, p_task_id uuid) returns void
language sql set search_path = '' as $$
  select fm_private.lock_request_task(p_group_id, p_task_id, fm_private.group_user_id())
$$;

create function fm_private.resolve_task_request(
  p_group_id uuid, p_task_id uuid, p_request_id uuid, p_status text, p_actor uuid, p_notice_id uuid default null
) returns text language plpgsql set search_path = '' as $$
declare req public.fm_group_task_requests;
begin
  perform fm_private.lock_request_task(p_group_id, p_task_id, p_actor);
  if p_status is null or p_status not in ('accepted','declined','withdrawn') then raise check_violation; end if;
  select * into req from public.fm_group_task_requests where id = p_request_id and group_id = p_group_id
    and task_id = p_task_id and status = 'pending' and (p_notice_id is null or notice_id = p_notice_id) for update;
  if not found then raise sqlstate 'PT409' using message = 'request changed'; end if;
  if p_actor is distinct from (case when p_status = 'withdrawn' then req.requested_by else req.user_id end) then
    raise insufficient_privilege;
  end if;
  update public.fm_group_task_requests set status = p_status, resolved_at = now() where id = req.id;
  if p_status = 'accepted' then
    insert into public.fm_group_task_assignments(task_id, user_id, assigned_by) values (p_task_id, p_actor, p_actor);
  end if;
  return p_status;
end $$;
revoke all on function fm_private.lock_request_task(uuid,uuid,uuid),
  fm_private.resolve_task_request(uuid,uuid,uuid,text,uuid,uuid) from public, anon, authenticated, service_role;

create or replace function public.fm_group_resolve_task_request(
  p_group_id uuid, p_task_id uuid, p_request_id uuid, p_status text
) returns text language sql security definer set search_path = '' as $$
  select fm_private.resolve_task_request(p_group_id, p_task_id, p_request_id, p_status, fm_private.group_user_id())
$$;

create function public.fm_group_connector_slack_action(
  p_workspace_id text, p_channel_id text, p_slack_user_id text, p_action text, p_reference uuid,
  p_action_at timestamptz, p_code_hash text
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
    select * into sent from public.fm_muripo_sends where provider = 'slack' and action_id = p_reference and result = 'sent';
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

  select s.user_id into actor from fm_private.group_slack_members s
    join public.fm_group_memberships m on m.group_id = s.group_id and m.user_id = s.user_id
    where s.group_id = grp and s.slack_user_id = p_slack_user_id and m.status = 'active' for share of s;
  if actor is null then
    delete from fm_private.group_slack_members where group_id = grp and expires_at <= clock_timestamp();
    insert into fm_private.group_slack_members(group_id, slack_user_id, code_hash, expires_at)
      values (grp, p_slack_user_id, p_code_hash, clock_timestamp() + interval '10 minutes')
      on conflict (group_id, slack_user_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at
      where group_slack_members.user_id is null;
    if not found then return unavailable; end if;
    return jsonb_build_object('status','link','group_id',grp);
  end if;
  if p_action = 'command' then return jsonb_build_object('status','connected','group_id',grp); end if;
  if p_action in ('meeting_ack','meeting_alternative') then
    response := case p_action when 'meeting_ack' then 'attending' else 'async' end;
    update public.fm_group_meeting_participants p set attendance = response
      from public.fm_group_meetings m
      where p.group_id = grp and p.meeting_id = sent.meeting_id and p.user_id = actor and actor <> sent.user_id
        and p.updated_at < p_action_at and m.group_id = grp and m.id = p.meeting_id
        and m.end_at > clock_timestamp() and m.updated_at = sent.meeting_version;
    if not found then return unavailable; end if;
  else
    if req.user_id is distinct from actor then return unavailable; end if;
    response := fm_private.resolve_task_request(grp, req.task_id, req.id,
      case p_action when 'task_accept' then 'accepted' else 'declined' end, actor, p_reference);
  end if;
  return jsonb_build_object('status',response);
end $$;

revoke all on function public.fm_group_connector_slack_action(text,text,text,text,uuid,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.fm_group_connector_slack_action(text,text,text,text,uuid,timestamptz,text) to service_role;

commit;
