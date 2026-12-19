begin;

alter table public.fm_group_meetings
  add column google_event_key text check (google_event_key ~ '^[0-9a-f]{64}$');
comment on column public.fm_group_meetings.google_event_key is 'ブラウザがグループと予定の回から計算した SHA-256。手入力では NULL。';
create unique index fm_group_meetings_google_event
  on public.fm_group_meetings (group_id, google_event_key) where google_event_key is not null;
grant insert (google_event_key) on public.fm_group_meetings to authenticated;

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
    delete from public.fm_group_meeting_participants where group_id = p_group_id and meeting_id = saved_id;
    insert into public.fm_group_meeting_participants (group_id, meeting_id, user_id)
      select p_group_id, saved_id, participant from unnest(p_participant_ids) participant;
  end if;
  return query select saved_id;
end $$;

commit;
