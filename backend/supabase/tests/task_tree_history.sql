-- 開始時刻の受付を 24 時間以内に制限するトリガーの導入前に記録する。
insert into auth.users values (md5('tree-migration')::uuid);
set role authenticated;
select set_config('request.jwt.claim.sub', md5('tree-migration')::uuid::text, false);
insert into public.fm_tasks (id, title) values (md5('plain')::uuid, '工程なし');
insert into public.fm_task_steps (id, task_id, title, minutes, position)
  values (md5('d')::uuid, md5('plain')::uuid, '単独', 20, 5);
insert into public.fm_focus_sessions (task_id, step_id, planned_minutes, started_at, ended_at, completed)
  values (md5('plain')::uuid, md5('d')::uuid, 20, now() - interval '2 days',
          now() - interval '2 days' + interval '20 minutes', true);
