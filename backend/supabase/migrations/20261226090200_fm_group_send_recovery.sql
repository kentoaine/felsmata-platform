begin;

create function fm_private.send_stalled(started_at timestamptz) returns boolean
language sql stable set search_path = '' as $$
  select started_at <= statement_timestamp() - interval '1 minute'
$$;
revoke all on function fm_private.send_stalled(timestamptz) from public, anon, authenticated, service_role;

create or replace function public.fm_group_connector_send_begin(p_group_id uuid, p_provider text, p_send_id uuid, p_revision bigint)
returns table (result text, channel_name text, revision bigint, disabled boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  uid uuid := fm_private.group_user_id();
  conn public.fm_group_connector_connections;
  prior text;
begin
  perform from public.fm_group_groups where id = p_group_id for share;
  if public.fm_group_role(p_group_id, true) is null then raise insufficient_privilege; end if;
  select * into conn from public.fm_group_connector_connections c
    where c.group_id = p_group_id and c.provider = p_provider;
  insert into public.fm_muripo_sends (user_id, send_id, provider, result) values (uid, p_send_id, p_provider, 'sending')
    on conflict do nothing;
  if not found then
    update public.fm_muripo_sends s set result = 'unknown'
      where s.user_id = uid and s.send_id = p_send_id and s.provider = p_provider
        and s.result = 'sending' and fm_private.send_stalled(s.created_at);
    select s.result into prior from public.fm_muripo_sends s
      where s.user_id = uid and s.send_id = p_send_id and s.provider = p_provider;
    if not found then raise sqlstate 'PT409' using message = 'send id already used'; end if;
    return query select prior, conn.channel_name, conn.revision, conn.disabled_at is not null;
    return;
  end if;
  if conn.disabled_at is not null or conn.channel_id is null or conn.revision is distinct from p_revision then
    update public.fm_muripo_sends s set result = 'rejected_changed' where s.user_id = uid and s.send_id = p_send_id;
    return query select 'rejected_changed'::text, conn.channel_name, conn.revision, conn.disabled_at is not null;
    return;
  end if;
  return query select 'send'::text, conn.channel_name, conn.revision, false;
end $$;

create or replace function public.fm_group_connector_send_finish(p_provider text, p_send_id uuid, p_result text) returns void
language plpgsql security definer set search_path = '' as $$
declare actor uuid := fm_private.group_user_id();
begin
  if p_result is null or p_result not in ('sent', 'rejected_changed', 'failed', 'unknown') then raise check_violation; end if;
  update public.fm_muripo_sends set result = p_result
    where user_id = actor and provider = p_provider and send_id = p_send_id and result = 'sending';
  if not found and not exists (select from public.fm_muripo_sends
      where user_id = actor and provider = p_provider and send_id = p_send_id and result = p_result)
    then raise insufficient_privilege; end if;
end $$;

create function fm_private.apply_sent_attendance() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.fm_group_meeting_participants p
    set attendance = case new.meeting_kind when 'async' then 'async' else 'declined' end
    from public.fm_group_meetings m join public.fm_group_groups g on g.id = m.group_id
    where p.group_id = new.meeting_group_id and p.meeting_id = new.meeting_id and p.user_id = new.user_id
      and p.updated_at = new.attendance_version and g.status = 'active'
      and m.group_id = p.group_id and m.id = p.meeting_id and m.end_at > clock_timestamp()
      and m.updated_at = new.meeting_version;
  return new;
end $$;
revoke all on function fm_private.apply_sent_attendance() from public, anon, authenticated, service_role;
create trigger fm_apply_sent_attendance after update of result on public.fm_muripo_sends
  for each row when (new.result = 'sent' and old.result <> 'sent' and new.meeting_id is not null)
  execute function fm_private.apply_sent_attendance();

commit;
