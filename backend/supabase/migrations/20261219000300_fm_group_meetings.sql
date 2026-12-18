begin;

create table public.fm_group_meetings (
  group_id uuid not null references public.fm_group_groups on delete cascade,
  id uuid not null default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120 and title ~ '[^[:space:]　]'),
  start_at timestamptz not null,
  end_at timestamptz not null,
  meeting_url text check (
    char_length(meeting_url) <= 2048
    and meeting_url ~* '^https://[a-z0-9-]+(\.[a-z0-9-]+)*(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]\\]*)?$'
    and coalesce(substring(lower(meeting_url) from '^https://[^/:?#]+:([0-9]{1,5})')::int, 443) between 1 and 65535
  ),
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (group_id, id),
  check (isfinite(start_at) and isfinite(end_at) and start_at < end_at and end_at - start_at <= interval '24 hours')
);
create index fm_group_meetings_by_start on public.fm_group_meetings (group_id, start_at, id);
create index fm_group_meetings_by_creator on public.fm_group_meetings (created_by);
create trigger fm_group_meetings_updated before update on public.fm_group_meetings
  for each row execute function fm_private.stamp_schedule_update();

create table public.fm_group_meeting_participants (
  group_id uuid not null,
  meeting_id uuid not null,
  user_id uuid not null,
  required_status text generated always as ('active'::text) stored,
  primary key (group_id, meeting_id, user_id),
  foreign key (group_id, meeting_id) references public.fm_group_meetings on delete cascade,
  foreign key (group_id, user_id, required_status)
    references public.fm_group_memberships (group_id, user_id, status) on delete cascade
);
create index fm_group_meeting_participants_by_member on public.fm_group_meeting_participants (group_id, user_id);

create function fm_private.remove_meeting_participation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.fm_group_meeting_participants where group_id = old.group_id and user_id = old.user_id;
  return new;
end $$;
revoke all on function fm_private.remove_meeting_participation() from public, anon, authenticated;
create trigger fm_group_remove_meeting_participation before update of status on public.fm_group_memberships
  for each row when (old.status = 'active' and new.status <> 'active') execute function fm_private.remove_meeting_participation();

create function fm_private.can_manage_meeting(p_group_id uuid, p_created_by uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select case public.fm_group_role(p_group_id, true)
    when 'owner' then true
    when 'member' then p_created_by = (select auth.uid())
    else false end
$$;
revoke all on function fm_private.can_manage_meeting(uuid, uuid) from public, anon;
grant execute on function fm_private.can_manage_meeting(uuid, uuid) to authenticated;

alter table public.fm_group_meetings enable row level security;
alter table public.fm_group_meeting_participants enable row level security;
revoke all on public.fm_group_meetings, public.fm_group_meeting_participants from public, anon, authenticated;
grant select, insert (group_id, title, start_at, end_at, meeting_url),
  update (title, start_at, end_at, meeting_url), delete on public.fm_group_meetings to authenticated;
grant select, insert (group_id, meeting_id, user_id), delete on public.fm_group_meeting_participants to authenticated;
create policy member_read on public.fm_group_meetings for select to authenticated
  using (public.fm_group_role(group_id) is not null);
create policy creator_or_owner on public.fm_group_meetings for all to authenticated
  using (fm_private.can_manage_meeting(group_id, created_by));
create policy member_read on public.fm_group_meeting_participants for select to authenticated
  using (public.fm_group_role(group_id) is not null);
create policy creator_or_owner on public.fm_group_meeting_participants for all to authenticated
  using (exists (select from public.fm_group_meetings m
    where m.group_id = fm_group_meeting_participants.group_id and m.id = meeting_id
      and fm_private.can_manage_meeting(m.group_id, m.created_by)));

create function public.fm_group_save_meeting(
  p_group_id uuid, p_meeting_id uuid, p_fields jsonb, p_participant_ids uuid[] default null
) returns table(id uuid)
language plpgsql security invoker set search_path = '' as $$
declare saved_id uuid;
begin
  if p_meeting_id is null then
    insert into public.fm_group_meetings as m (group_id, title, start_at, end_at, meeting_url)
      values (p_group_id, p_fields->>'title', (p_fields->>'start_at')::timestamptz,
        (p_fields->>'end_at')::timestamptz, p_fields->>'meeting_url')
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
revoke all on function public.fm_group_save_meeting(uuid, uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.fm_group_save_meeting(uuid, uuid, jsonb, uuid[]) to authenticated;

commit;
