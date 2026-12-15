begin;
set role authenticated;
do $$
declare
  owner_id uuid := '00000000-0000-0000-0000-00000000000a';
  task uuid;
  step uuid;
  stamp timestamptz;
  day date := date '2026-12-15';
begin
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  insert into public.fm_tasks (title) values ('下書き') returning id into task;
  insert into public.fm_task_steps (task_id, title, done_at) values (task, '準備', now());
  insert into public.fm_task_steps (task_id, title) values (task, '見直す') returning id into step;
  insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at, outcome)
    select task, step, day + n, 'normal', now(), case when n = 2 then 'dropped' else 'pending' end from generate_series(-1, 2) n;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', true);
  perform public.fm_complete_task(task, jsonb_build_object('plan_date', day));
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  if not exists (select from public.fm_tasks where id = task and status = 'open') then raise exception '他人が完了できた'; end if;

  perform public.fm_complete_task(task, jsonb_build_object('plan_date', day));
  select completed_at into strict stamp from public.fm_tasks where id = task and status = 'done';
  perform public.fm_complete_task(task, jsonb_build_object('plan_date', day + 1));
  if not exists (select from public.fm_task_steps where id = step and done_at = stamp)
    or not exists (select from public.fm_placements where step_id = step and plan_date = day and outcome = 'done' and done_at = stamp)
    or not exists (select from public.fm_placements where step_id = step and plan_date = day + 1 and outcome = 'dropped')
    or not exists (select from public.fm_placements where step_id = step and plan_date < day and outcome = 'pending')
    then raise exception '完了と再送で対象の一歩・配置だけを処理できない'; end if;

  update public.fm_tasks set status = 'open', completed_at = null where id = task;
  if not exists (select from public.fm_task_steps where id = step and done_at is null)
    or not exists (select from public.fm_task_steps where task_id = task and id <> step and done_at = now())
    or (select count(*) from public.fm_placements where step_id = step and outcome = 'pending' and plan_date <= day + 1) <> 3
    or not exists (select from public.fm_placements where step_id = step and plan_date = day + 2 and outcome = 'dropped')
    then raise exception '取り消しで元の進捗・配置に戻らない'; end if;

  insert into public.fm_task_steps (task_id, title) values (task, '整える');
  perform public.fm_complete_task(task, jsonb_build_object('plan_date', day));
  perform public.fm_set_step_done(step, null, day);
  update public.fm_tasks set status = 'open', completed_at = null where id = task;
  if (select count(*) from public.fm_task_steps where task_id = task and done_at is null) <> 1
    then raise exception '一歩の取り消しでほかの一歩まで戻した'; end if;
end $$;
rollback;
