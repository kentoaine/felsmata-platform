insert into auth.users values (md5('tree-migration')::uuid);
set role authenticated;
select set_config('request.jwt.claim.sub', md5('tree-migration')::uuid::text, false);
insert into public.fm_tasks (id, title, kind) values
  (md5('planned')::uuid, '工程あり', 'slides'), (md5('plain')::uuid, '工程なし', null),
  (md5('empty')::uuid, '一歩なし', null);
insert into public.fm_task_phases (id, task_id, phase_key, title, todo, minutes, base_minutes, position) values
  (md5('first')::uuid, md5('planned')::uuid, 'outline', '構成', '順番を決める', 15, 15, 2),
  (md5('last')::uuid, md5('planned')::uuid, 'build', '組み立て', '', 25, 25, 8);
insert into public.fm_task_steps (id, task_id, phase_id, title, minutes, position, done_at) values
  (md5('a')::uuid, md5('planned')::uuid, md5('first')::uuid, '要点', 5, 1, now() - interval '1 hour'),
  (md5('b')::uuid, md5('planned')::uuid, md5('first')::uuid, '順序', 10, 7, now()),
  (md5('c')::uuid, md5('planned')::uuid, md5('last')::uuid, '組む', 25, 9, null),
  (md5('d')::uuid, md5('plain')::uuid, null, '単独', 20, 5, null);
select * from public.fm_upsert_focus_session(md5('planned')::uuid, md5('b')::uuid, 10,
  now() - interval '30 minutes', now(), true, 12);
