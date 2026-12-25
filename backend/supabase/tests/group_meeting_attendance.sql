\set ON_ERROR_STOP on
begin;

insert into auth.users select md5(actor)::uuid from unnest(array[
  'reply-owner', 'reply-author', 'reply-peer', 'reply-pending', 'reply-outside'
]) actor;
insert into fm_group_groups (id, name) values
  (md5('reply-group')::uuid, 'チームA'), (md5('reply-other')::uuid, 'チームB');
insert into fm_group_memberships (group_id, user_id, role, status) values
  (md5('reply-group')::uuid, md5('reply-owner')::uuid, 'owner', 'active'),
  (md5('reply-group')::uuid, md5('reply-author')::uuid, 'member', 'active'),
  (md5('reply-group')::uuid, md5('reply-peer')::uuid, 'member', 'active'),
  (md5('reply-group')::uuid, md5('reply-pending')::uuid, 'member', 'pending'),
  (md5('reply-other')::uuid, md5('reply-outside')::uuid, 'owner', 'active');

set local role authenticated;
create function pg_temp.login(actor uuid) returns text language sql as $$
  select set_config('request.jwt.claim.sub', actor::text, true)
$$;

do $$
declare
  grp uuid := md5('reply-group')::uuid;
  owner_id uuid := md5('reply-owner')::uuid;
  author uuid := md5('reply-author')::uuid;
  peer uuid := md5('reply-peer')::uuid;
  meeting uuid; imported uuid; ended uuid; actor uuid; answer text;
  draft jsonb := jsonb_build_object('title', '確認', 'start_at', now(), 'end_at', now() + interval '1 hour');
begin
  if has_column_privilege('anon', 'fm_group_meeting_participants', 'attendance', 'select,insert,update')
      or has_column_privilege('fm_group_meeting_participants', 'attendance', 'insert')
      or has_column_privilege('fm_group_meeting_participants', 'user_id', 'update')
      or has_column_privilege('fm_group_meeting_participants', 'group_id', 'update')
      or has_column_privilege('fm_group_meeting_participants', 'meeting_id', 'update') then
    raise exception '回答者や登録時の回答を指定できるか、匿名に回答権限がある';
  end if;
  perform pg_temp.login(author);
  select id into strict meeting from fm_group_save_meeting(grp, null, draft, array[author, peer]);
  select id into strict imported from fm_group_save_meeting(grp, null,
    draft || jsonb_build_object('google_event_key', repeat('c', 64)));
  select id into strict ended from fm_group_save_meeting(grp, null,
    draft || jsonb_build_object('start_at', now() - interval '1 hour', 'end_at', now()), array[peer]);
  if exists (select from fm_group_meeting_participants where attendance is not null) then
    raise exception '会議の登録だけで出欠が決まった';
  end if;
  perform pg_temp.login(peer);
  update fm_group_meeting_participants set attendance = 'declined' where meeting_id in (ended, imported);
  if found or exists (select from fm_group_meeting_participants where meeting_id = imported) then
    raise exception '終了済み・参加者なしの会議に回答できた';
  end if;
  foreach answer in array array['declined', 'declined', 'async', 'attending', null, 'declined'] loop
    update fm_group_meeting_participants set attendance = answer where group_id = grp and meeting_id = meeting;
    if not found or not exists (select from fm_group_meeting_participants
      where meeting_id = meeting and user_id = peer and attendance is not distinct from answer)
      or exists (select from fm_group_meeting_participants where meeting_id = meeting and user_id = author and attendance is not null) then
      raise exception '本人の出欠だけを変更・解除できない';
    end if;
  end loop;
  begin
    update fm_group_meeting_participants set attendance = 'unknown' where meeting_id = meeting;
    raise exception '未定義の回答が保存された';
  exception when check_violation then null;
  end;
  foreach actor in array array[md5('reply-outside')::uuid, md5('reply-pending')::uuid, peer] loop
    perform pg_temp.login(actor);
    if actor = peer then perform set_config('request.jwt.claims', '{"is_anonymous":true}', true); end if;
    if exists (select from fm_group_meeting_participants where meeting_id = meeting) then
      raise exception '所属外・承認待ち・匿名の利用者に回答が見えた';
    end if;
    update fm_group_meeting_participants set attendance = 'attending' where meeting_id = meeting;
    if found then raise exception '所属外・承認待ち・匿名の利用者が回答できた'; end if;
  end loop;
  perform set_config('request.jwt.claims', '{}', true);
  foreach actor in array array[owner_id, author] loop
    perform pg_temp.login(actor);
    if not exists (select from fm_group_meeting_participants
      where meeting_id = meeting and user_id = peer and attendance = 'declined') then
      raise exception 'チームに本人の回答が見えない';
    end if;
    update fm_group_meeting_participants set attendance = null where meeting_id = meeting and user_id = peer;
    if found then raise exception 'owner・作成者が他人の回答を取り消せた'; end if;
  end loop;
  perform fm_group_save_meeting(grp, meeting, '{"title":"更新"}', array[peer, owner_id]);
  if not exists (select from fm_group_meeting_participants
      where meeting_id = meeting and user_id = peer and attendance = 'declined')
    or not exists (select from fm_group_meeting_participants
      where meeting_id = meeting and user_id = owner_id and attendance is null)
    or exists (select from fm_group_meeting_participants where meeting_id = meeting and user_id = author) then
    raise exception '参加者を変更すると残る人の回答が変わるか、参加者が違う';
  end if;
  perform fm_group_save_meeting(grp, meeting, '{}', array[owner_id]);
  perform fm_group_save_meeting(grp, meeting, '{}', array[peer, owner_id]);
  if not exists (select from fm_group_meeting_participants
      where meeting_id = meeting and user_id = peer and attendance is null) then
    raise exception '一度外した参加者の回答が復活した';
  end if;
  perform pg_temp.login(peer);
  update fm_group_meeting_participants set attendance = 'async' where meeting_id = meeting;
  perform fm_group_set_membership(grp, peer, 'left');
  if exists (select from fm_group_meeting_participants where meeting_id = meeting) then
    raise exception '退会後も出欠が読める';
  end if;
  perform pg_temp.login(owner_id);
  if exists (select from fm_group_meeting_participants where meeting_id = meeting and user_id = peer) then
    raise exception '退会後も回答が残っている';
  end if;
  update fm_group_meeting_participants set attendance = 'attending' where meeting_id = meeting;
  update fm_group_groups set status = 'stopped' where id = grp;
  update fm_group_meeting_participants set attendance = null where meeting_id = meeting;
  if found or not exists (select from fm_group_meeting_participants
      where meeting_id = meeting and user_id = owner_id and attendance = 'attending') then
    raise exception '停止中のチームで過去の回答を読めないか、変更できた';
  end if;
end $$;
rollback;
