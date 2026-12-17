set role authenticated;
select set_config('request.jwt.claim.sub', md5('tree-migration')::uuid::text, false);
insert into public.fm_tasks (id, title, kind) values
  (md5('planned')::uuid, '工程あり', 'slides'), (md5('empty')::uuid, '一歩なし', null);
insert into public.fm_tasks (id, title, status) values
  (md5('inbox-empty')::uuid, '未受け入れ', 'inbox'), (md5('done-empty')::uuid, '完了', 'done');
insert into public.fm_task_phases (id, task_id, phase_key, title, todo, minutes, base_minutes, position, skipped) values
  (md5('first')::uuid, md5('planned')::uuid, 'outline', '構成', '順番を決める', 15, 15, 2, false),
  (md5('skipped')::uuid, md5('planned')::uuid, 'draft', '下書き', '', 0, 15, 3, true),
  (md5('last')::uuid, md5('planned')::uuid, 'build', '組み立て', '', 35, 35, 8, false);
insert into public.fm_task_steps (id, task_id, phase_id, title, minutes, position, done_at) values
  (md5('a')::uuid, md5('planned')::uuid, md5('first')::uuid, '要点', 5, 1, now() - interval '1 hour'),
  (md5('b')::uuid, md5('planned')::uuid, md5('first')::uuid, '順序', 10, 7, now()),
  (md5('c')::uuid, md5('planned')::uuid, md5('last')::uuid, '組む', 25, 9, null),
  (md5('e')::uuid, md5('planned')::uuid, md5('last')::uuid, '表紙', 10, 10, now());
select * from public.fm_upsert_focus_session(md5('planned')::uuid, md5('b')::uuid, 10,
  now() - interval '30 minutes', now(), true, 12);
select * from public.fm_upsert_focus_session(md5('planned')::uuid, null, 25,
  now() - interval '2 hours', now() - interval '100 minutes', true);
select * from public.fm_upsert_focus_session(md5('planned')::uuid, md5('c')::uuid, 25,
  now() - interval '1 hour', now() - interval '55 minutes', false, 10);
select * from public.fm_upsert_focus_session(md5('planned')::uuid, md5('c')::uuid, 25,
  now() - interval '5 minutes', null, false);
