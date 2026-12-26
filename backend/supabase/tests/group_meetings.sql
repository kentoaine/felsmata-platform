\set ON_ERROR_STOP on
begin;
insert into auth.users select md5(actor)::uuid from unnest(array[
  'meeting-owner', 'meeting-author', 'meeting-peer', 'meeting-pending', 'meeting-outsider'
]) actor;
insert into fm_group_groups (id, name) values
  (md5('meeting-group')::uuid, 'チームA'), (md5('meeting-other')::uuid, 'チームB');
insert into fm_group_memberships (group_id, user_id, role, status) values
  (md5('meeting-group')::uuid, md5('meeting-owner')::uuid, 'owner', 'active'),
  (md5('meeting-group')::uuid, md5('meeting-author')::uuid, 'member', 'active'),
  (md5('meeting-group')::uuid, md5('meeting-peer')::uuid, 'member', 'active'),
  (md5('meeting-group')::uuid, md5('meeting-pending')::uuid, 'member', 'pending'),
  (md5('meeting-other')::uuid, md5('meeting-owner')::uuid, 'owner', 'active'),
  (md5('meeting-other')::uuid, md5('meeting-outsider')::uuid, 'member', 'active');

set local role authenticated;
create function pg_temp.login(actor uuid) returns text language sql as $$
  select set_config('request.jwt.claim.sub', actor::text, true)
$$;

do $$
declare
  owner_id uuid := md5('meeting-owner')::uuid;
  author uuid := md5('meeting-author')::uuid;
  peer uuid := md5('meeting-peer')::uuid;
  pending uuid := md5('meeting-pending')::uuid;
  outsider uuid := md5('meeting-outsider')::uuid;
  grp uuid := md5('meeting-group')::uuid;
  other_group uuid := md5('meeting-other')::uuid;
  meeting uuid; second_meeting uuid; actor uuid; fields jsonb;
  imported uuid; event_key text := repeat('b', 64);
  draft jsonb := '{"title":"打ち合わせ","start_at":"2026-12-19T01:00:00Z","end_at":"2026-12-19T02:00:00Z",
    "meeting_url":"https://meet.example.invalid/room?key=1#section"}';
begin
  if has_table_privilege('anon', 'fm_group_meetings', 'select')
      or has_table_privilege('anon', 'fm_group_meeting_participants', 'select')
      or has_function_privilege('anon', 'fm_group_save_meeting(uuid,uuid,jsonb,uuid[])', 'execute') then
    raise exception '匿名に会議の権限がある';
  end if;
  perform pg_temp.login(author);
  if has_column_privilege('fm_group_meetings', 'google_event_key', 'update') then
    raise exception '取り込み元を差し替えられる';
  end if;
  begin
    perform fm_group_save_meeting(grp, null, draft || '{"google_event_key":"raw-id"}');
    raise exception '照合用の値以外が保存された';
  exception when check_violation then null;
  end;
  fields := draft || jsonb_build_object('google_event_key', event_key);
  select id into strict imported from fm_group_save_meeting(grp, null, fields);
  perform fm_group_save_meeting(grp, imported, '{"title":"変更後","google_event_key":null}');
  if not exists (select from fm_group_meetings where id = imported and title = '変更後' and google_event_key = event_key)
      or exists (select from fm_group_meeting_participants where meeting_id = imported) then
    raise exception '編集で照合用の値が失われたか、取り込み時に参加者が追加された';
  end if;
  perform fm_group_save_meeting(grp, imported, '{}', array[author, peer]);
  if (select count(*) from fm_group_meeting_participants where meeting_id = imported and attendance is null) <> 2
      or (select google_event_key from fm_group_meetings where id = imported) is distinct from event_key then
    raise exception '取り込み後の参加者または照合用の値が違う';
  end if;
  perform pg_temp.login(peer);
  if exists (select from fm_group_save_meeting(grp, imported, '{}', array[peer])) then
    raise exception '参加者が作成者の許可なく名簿を変更できた';
  end if;
  begin
    perform fm_group_save_meeting(grp, null, fields);
    raise exception '別のメンバーが同じ予定を二重に登録できた';
  exception when unique_violation then null;
  end;
  perform pg_temp.login(outsider);
  if exists (select from fm_group_meetings where google_event_key = event_key) then
    raise exception '所属外の取り込みが見える';
  end if;
  perform fm_group_save_meeting(other_group, null, fields);
  perform pg_temp.login(author);
  delete from fm_group_meetings where id = imported;
  perform fm_group_save_meeting(grp, null, fields);
  if (select count(*) from fm_group_meetings where google_event_key = event_key) <> 1 then
    raise exception '削除後の再登録かグループごとの絞り込みができない';
  end if;
  select id into strict meeting from fm_group_save_meeting(grp, null, draft, array[author,peer]);
  if not exists (select from fm_group_meetings where id = meeting and created_by = author and created_at = updated_at)
    then raise exception '作成者か作成日時が違う'; end if;
  perform set_config('request.jwt.claims', '{"is_anonymous":true}', true);
  if exists (select from fm_group_meetings where id = meeting)
      or exists (select from fm_group_meeting_participants where meeting_id = meeting) then
    raise exception '匿名セッションに会議が見える';
  end if;
  perform set_config('request.jwt.claims', '{}', true);
  if has_column_privilege('fm_group_meetings', 'created_by', 'insert,update')
      or has_column_privilege('fm_group_meetings', 'group_id', 'update')
      or has_column_privilege('fm_group_meetings', 'created_at', 'update')
      or has_column_privilege('fm_group_meetings', 'updated_at', 'update') then
    raise exception '作成者・所属・記録時刻を上書きできる';
  end if;
  foreach fields in array array[
    '{"title":""}'::jsonb, '{"title":"   "}', jsonb_build_object('title', repeat('題',121)),
    '{"end_at":"2026-12-19T01:00:00Z"}', '{"end_at":"2026-12-19T00:59:00Z"}',
    '{"end_at":"2026-12-20T01:01:00Z"}', '{"end_at":"infinity"}',
    '{"meeting_url":"http://meet.example.invalid"}', '{"meeting_url":"https://"}',
    '{"meeting_url":"https:///path"}', '{"meeting_url":"https://user@meet.example.invalid"}',
    '{"meeting_url":"HTTPS://meet.example.invalid:99999"}', '{"meeting_url":"https://meet.example.invalid/a b"}'
  ] loop
    begin
      perform fm_group_save_meeting(grp, meeting, fields);
      raise exception '不正な会議の変更が通った';
    exception when check_violation then null;
    end;
  end loop;
  foreach actor in array array[pending, outsider] loop
    begin
      perform fm_group_save_meeting(grp, meeting, '{"title":"変更"}', array[actor]);
      raise exception '未承認・所属外の参加者を登録できた';
    exception when foreign_key_violation then null;
    end;
    if (select title from fm_group_meetings where id = meeting) is distinct from draft->>'title'
        or (select count(*) from fm_group_meeting_participants where meeting_id = meeting) <> 2 then
      raise exception '参加者の保存に失敗したときに一部の変更が残った';
    end if;
    perform pg_temp.login(actor);
    if exists (select from fm_group_meetings where group_id = grp)
        or exists (select from fm_group_meeting_participants where group_id = grp) then
      raise exception '未承認・所属外の会議が見える';
    end if;
    begin
      perform fm_group_save_meeting(grp, null, draft);
      raise exception '未承認・所属外のグループに登録できた';
    exception when insufficient_privilege then null;
    end;
    perform pg_temp.login(author);
  end loop;
  perform fm_group_save_meeting(grp, meeting, jsonb_build_object('title', repeat('題',120), 'meeting_url', null));
  if not exists (select from fm_group_meetings where id = meeting and updated_at > created_at
      and char_length(title) = 120 and meeting_url is null) then raise exception '作成者の編集が反映されない'; end if;
  select id into strict second_meeting from fm_group_save_meeting(grp, null, draft);
  perform fm_group_save_meeting(grp, second_meeting, '{"end_at":"2026-12-20T01:00:00Z"}', array[peer]);
  perform fm_group_save_meeting(grp, second_meeting, '{}', '{}');
  if exists (select from fm_group_meeting_participants where meeting_id = second_meeting)
      or not exists (select from fm_group_meetings where id = second_meeting and end_at - start_at = interval '24 hours'
        and meeting_url = draft->>'meeting_url') then raise exception '空の一覧で参加者だけを外せない'; end if;
  delete from fm_group_meetings where id = second_meeting;
  if not found then raise exception '作成者が削除できない'; end if;

  perform pg_temp.login(peer);
  if not exists (select from fm_group_meetings where id = meeting)
      or (select count(*) from fm_group_meeting_participants where meeting_id = meeting) <> 2 then
    raise exception 'メンバーが会議と参加者を読めない';
  end if;
  if exists (select from fm_group_save_meeting(grp, meeting, draft, array[peer])) then
    raise exception '参加者が他人の会議を編集できた';
  end if;
  delete from fm_group_meetings where id = meeting;
  if found then raise exception '参加者が他人の会議を削除できた'; end if;
  delete from fm_group_meeting_participants where meeting_id = meeting;
  if found then raise exception '参加者が参加者を外せた'; end if;
  begin
    insert into fm_group_meeting_participants(group_id, meeting_id, user_id) values (grp, meeting, owner_id);
    raise exception '参加者が参加者を追加できた';
  exception when insufficient_privilege then null;
  end;
  perform fm_group_set_membership(grp, peer, 'left');
  if exists (select from fm_group_meetings where id = meeting)
      or exists (select from fm_group_meeting_participants where group_id = grp) then
    raise exception '退会後も会議が見える';
  end if;

  perform pg_temp.login(owner_id);
  if exists (select from fm_group_meeting_participants where user_id = peer) then raise exception '退会者が残っている'; end if;
  if exists (select from fm_group_save_meeting(other_group, meeting, draft)) then raise exception '別チーム経由で編集できた'; end if;
  begin
    insert into fm_group_meeting_participants(group_id, meeting_id, user_id) values (other_group, meeting, outsider);
    raise exception '別チーム経由で参加者を指定できた';
  exception when insufficient_privilege then null;
  end;
  perform fm_group_set_membership(grp, author, 'removed');
  if exists (select from fm_group_meeting_participants where meeting_id = meeting) then raise exception '外した人が残っている'; end if;
  perform pg_temp.login(author);
  if exists (select from fm_group_save_meeting(grp, meeting, draft)) then raise exception '外した作成者が編集できた'; end if;

  perform pg_temp.login(owner_id);
  perform fm_group_save_meeting(grp, meeting, draft, array[owner_id]);
  if not exists (select from fm_group_meeting_participants where meeting_id = meeting and user_id = owner_id)
    then raise exception 'owner が参加者を編集できない'; end if;
  delete from fm_group_meetings where id = meeting;
  if not found or exists (select from fm_group_meeting_participants where meeting_id = meeting)
    then raise exception 'owner による削除で会議か参加者が残った'; end if;

  select id into strict meeting from fm_group_save_meeting(grp, null, draft, array[owner_id]);
  update fm_group_groups set status = 'stopped' where id = grp;
  if not exists (select from fm_group_meetings where id = meeting)
      or not exists (select from fm_group_meeting_participants where meeting_id = meeting)
    then raise exception '停止後に読めない'; end if;
  begin
    perform fm_group_save_meeting(grp, null, draft);
    raise exception '停止後に登録できた';
  exception when insufficient_privilege then null;
  end;
  if exists (select from fm_group_save_meeting(grp, meeting, draft, '{}')) then raise exception '停止後に編集できた'; end if;
  delete from fm_group_meeting_participants where meeting_id = meeting;
  if found then raise exception '停止後に参加者を外せた'; end if;
  delete from fm_group_meetings where id = meeting;
  if found then raise exception '停止後に会議を削除できた'; end if;
end $$;
rollback;
