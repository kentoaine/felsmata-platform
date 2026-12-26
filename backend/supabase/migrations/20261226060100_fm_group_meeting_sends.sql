begin;

alter table public.fm_group_meeting_participants
  add column updated_at timestamptz not null default clock_timestamp();
create trigger fm_group_attendance_updated before update of attendance on public.fm_group_meeting_participants
  for each row execute function fm_private.stamp_schedule_update();

alter table public.fm_muripo_sends
  add column meeting_group_id uuid,
  add column meeting_id uuid,
  add column meeting_kind text check (meeting_kind in ('decline', 'async', 'reschedule')),
  add column meeting_version timestamptz,
  add column attendance_version timestamptz,
  add column connector_revision bigint,
  add column action_id uuid unique,
  add foreign key (meeting_group_id, meeting_id, user_id)
    references public.fm_group_meeting_participants(group_id, meeting_id, user_id)
    on delete set null (meeting_group_id, meeting_id);
create index fm_muripo_sends_participant on public.fm_muripo_sends (meeting_group_id, meeting_id, user_id)
  where meeting_id is not null;

create function public.fm_group_connector_send_begin(
  p_group_id uuid, p_provider text, p_send_id uuid, p_revision bigint, p_meeting_id uuid, p_kind text
) returns table (result text, channel_name text, revision bigint, disabled boolean, meeting jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := fm_private.group_user_id();
  sending record;
  event record;
  reference uuid := gen_random_uuid();
begin
  if p_meeting_id is null or p_kind is null or p_kind not in ('decline', 'async', 'reschedule') then
    raise check_violation;
  end if;
  select * into strict sending from public.fm_group_connector_send_begin(p_group_id, p_provider, p_send_id, p_revision);
  if sending.result = 'send' then
    select m.title, m.start_at, m.end_at, m.updated_at, p.updated_at as attendance_version into event
      from public.fm_group_meetings m join public.fm_group_meeting_participants p
        on p.group_id = m.group_id and p.meeting_id = m.id and p.user_id = actor
      where m.group_id = p_group_id and m.id = p_meeting_id and m.end_at > clock_timestamp()
      for share of m, p;
    if not found then raise insufficient_privilege; end if;
    update public.fm_muripo_sends s set meeting_group_id = p_group_id, meeting_id = p_meeting_id,
      meeting_kind = p_kind, meeting_version = event.updated_at, attendance_version = event.attendance_version,
      connector_revision = p_revision, action_id = reference
      where s.user_id = actor and s.send_id = p_send_id;
    meeting := jsonb_build_object('title', event.title, 'start_at', event.start_at, 'end_at', event.end_at, 'action_id', reference);
  elsif sending.result <> 'rejected_changed' and not exists (
    select from public.fm_muripo_sends s where s.user_id = actor and s.send_id = p_send_id
      and s.meeting_group_id = p_group_id and s.meeting_id = p_meeting_id and s.meeting_kind = p_kind
  ) then
    raise sqlstate 'PT409' using message = 'send id already used';
  end if;
  return query select sending.result, sending.channel_name, sending.revision, sending.disabled, meeting;
end $$;
revoke all on function public.fm_group_connector_send_begin(uuid,text,uuid,bigint,uuid,text) from public, anon, service_role;
grant execute on function public.fm_group_connector_send_begin(uuid,text,uuid,bigint,uuid,text) to authenticated;

create or replace function public.fm_group_connector_send_finish(p_provider text, p_send_id uuid, p_result text) returns void
language plpgsql security definer set search_path = '' as $$
declare sent public.fm_muripo_sends;
begin
  if p_result is null or p_result not in ('sent', 'rejected_changed', 'failed', 'unknown') then raise check_violation; end if;
  update public.fm_muripo_sends set result = p_result
    where user_id = fm_private.group_user_id() and provider = p_provider and send_id = p_send_id and result = 'sending'
    returning * into sent;
  if not found then raise insufficient_privilege; end if;
  if p_result <> 'sent' or sent.meeting_id is null then return; end if;
  update public.fm_group_meeting_participants p
    set attendance = case sent.meeting_kind when 'async' then 'async' else 'declined' end
    from public.fm_group_meetings m
    where p.group_id = sent.meeting_group_id and p.meeting_id = sent.meeting_id and p.user_id = sent.user_id
      and p.updated_at = sent.attendance_version and public.fm_group_role(p.group_id, true) is not null
      and m.group_id = p.group_id and m.id = p.meeting_id and m.end_at > clock_timestamp()
      and m.updated_at = sent.meeting_version;
end $$;

commit;
