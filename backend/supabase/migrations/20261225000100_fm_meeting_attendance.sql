begin;

alter table public.fm_group_meeting_participants
  add column attendance text check (attendance in ('attending', 'declined', 'async'));

drop policy creator_or_owner on public.fm_group_meeting_participants;
create policy creator_or_owner_add on public.fm_group_meeting_participants for insert to authenticated
  with check (exists (select from public.fm_group_meetings m
    where m.group_id = fm_group_meeting_participants.group_id and m.id = meeting_id
      and fm_private.can_manage_meeting(m.group_id, m.created_by)));
create policy creator_or_owner_remove on public.fm_group_meeting_participants for delete to authenticated
  using (exists (select from public.fm_group_meetings m
    where m.group_id = fm_group_meeting_participants.group_id and m.id = meeting_id
      and fm_private.can_manage_meeting(m.group_id, m.created_by)));

grant update (attendance) on public.fm_group_meeting_participants to authenticated;
create policy own_attendance on public.fm_group_meeting_participants for update to authenticated
  using (user_id = (select fm_private.group_user_id()) and public.fm_group_role(group_id, true) is not null
    and exists (select from public.fm_group_meetings m
      where m.group_id = fm_group_meeting_participants.group_id and m.id = meeting_id
        and m.end_at > statement_timestamp()));

create or replace function public.fm_group_save_meeting(
  p_group_id uuid, p_meeting_id uuid, p_fields jsonb, p_participant_ids uuid[] default null
) returns table(id uuid)
language plpgsql security invoker set search_path = '' as $$
declare saved_id uuid;
begin
  if p_meeting_id is null then
    insert into public.fm_group_meetings as m (group_id, title, start_at, end_at, meeting_url, google_event_key)
      values (p_group_id, p_fields->>'title', (p_fields->>'start_at')::timestamptz,
        (p_fields->>'end_at')::timestamptz, p_fields->>'meeting_url', p_fields->>'google_event_key')
      returning m.id into saved_id;
  else
    update public.fm_group_meetings m set
      title = coalesce(p_fields->>'title', m.title),
      start_at = coalesce((p_fields->>'start_at')::timestamptz, m.start_at),
      end_at = coalesce((p_fields->>'end_at')::timestamptz, m.end_at),
      meeting_url = case when p_fields ? 'meeting_url' then p_fields->>'meeting_url' else m.meeting_url end
    where m.group_id = p_group_id and m.id = p_meeting_id returning m.id into saved_id;
    if not found then return; end if;
  end if;
  if p_participant_ids is not null then
    delete from public.fm_group_meeting_participants
      where group_id = p_group_id and meeting_id = saved_id and user_id <> all(p_participant_ids);
    insert into public.fm_group_meeting_participants (group_id, meeting_id, user_id)
      select p_group_id, saved_id, participant from unnest(p_participant_ids) participant
      on conflict (group_id, meeting_id, user_id) do nothing;
  end if;
  return query select saved_id;
end $$;

commit;
