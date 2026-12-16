begin;
insert into auth.users values (md5('sync-owner')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('sync-owner')::uuid::text, true);

create function pg_temp.check_legacy_tree(task uuid, expected int) returns void language plpgsql as $$
begin
  if (select count(*) from public.fm_task_steps where task_id = task) <> expected
    or exists (
      select from (select * from public.fm_task_steps where task_id = task) s
        full join (select * from public.fm_task_nodes where task_id = task and is_action and archived_at is null) n using (id)
      where (s.title, s.user_id, s.phase_id, s.done_at, s.position)
        is distinct from (n.title, n.user_id, n.parent_id, n.done_at, n.position)
    ) or exists (
      select from (select * from public.fm_task_phases where task_id = task) p
        full join (select * from public.fm_task_nodes where task_id = task and not is_action and archived_at is null) n using (id)
      where (p.title, p.user_id, p.phase_key, coalesce(nullif(p.todo, ''), p.title), p.position)
        is distinct from (n.title, n.user_id, n.phase_key, n.done_criteria, n.position)
    ) then raise exception '旧表と木の内容が一致しない'; end if;
end $$;

do $$
declare
  task uuid;
  step uuid;
  original uuid;
  phase uuid;
  stamp timestamptz := now() - interval '1 hour';
  plan jsonb := '{
    "kind":"slides", "quantity":2, "estimate_minutes":20, "estimate_source":"table", "goal":"構成", "load":"normal",
    "phases":[{"key":"outline","title":"構成","todo":"順序","minutes":20,"base_minutes":20,
               "load":"normal","position":1,"skipped":false}],
    "steps":[{"phase_key":"outline","title":"一","minutes":10},{"phase_key":"outline","title":"二","minutes":10}]
  }';
  call_id uuid;
  item uuid;
  tasks jsonb;
  steps jsonb;
  grp uuid := gen_random_uuid();
  team_task uuid;
begin
  insert into public.fm_tasks (title) values ('資料') returning id into task;
  insert into public.fm_task_steps (task_id, title, minutes) values (task, '最初', 10);
  perform pg_temp.check_legacy_tree(task, 1);

  perform public.fm_replace_task_steps(task, '[{"title":"一","minutes":5},{"title":"二","minutes":15}]', '', 'normal');
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_replace_task_plan(task, plan, 0);
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_replace_task_plan(task, jsonb_set(plan, '{phases,0,todo}', '"構成が揃う"'), 0);
  perform pg_temp.check_legacy_tree(task, 2);

  select id into strict original from public.fm_task_steps where task_id = task and title = '一';
  select id into strict step from public.fm_task_steps where task_id = task and title = '二';
  perform public.fm_set_step_done(original, stamp, current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_set_step_done(original, null, current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_set_step_done(original, stamp, current_date);
  perform public.fm_complete_task(task, '{}');
  perform pg_temp.check_legacy_tree(task, 2);
  if exists (select from public.fm_task_nodes where task_id = task and done_at is null)
    then raise exception '直接完了でゴールが未完了のまま'; end if;
  update public.fm_tasks set status = 'open', completed_at = null where id = task;
  perform pg_temp.check_legacy_tree(task, 2);
  if (select count(*) from public.fm_task_nodes where task_id = task and done_at is not null) <> 1
    or not exists (select from public.fm_task_nodes where id = original and done_at = stamp)
    then raise exception '取り消しが元の進捗を変えた'; end if;

  insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
    values (task, step, current_date, 'normal', now());
  perform public.fm_set_node_done(step, now(), current_date);
  perform public.fm_set_node_done(step, now() + interval '1 minute', current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_tasks where id = task and status = 'done' and completed_at is not null)
    or not exists (select from public.fm_placements where step_id = step and outcome = 'done' and done_at = now())
    or not exists (select from public.fm_task_nodes where id = step and done_at = now())
    or not exists (select from public.fm_task_nodes where task_id = task and not is_action and done_at = now())
    then raise exception '行動の完了・再送で親・配置・完了時刻が違う'; end if;
  perform public.fm_set_node_done(step, null, current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_tasks where id = task and status = 'open' and completed_at is null)
    or not exists (select from public.fm_placements where step_id = step and outcome = 'pending' and done_at is null)
    or not exists (select from public.fm_task_nodes where task_id = task and not is_action and done_at is null)
    then raise exception '行動の取り消しで親・配置が戻らない'; end if;

  delete from public.fm_task_phases where task_id = task;
  perform pg_temp.check_legacy_tree(task, 2);

  insert into public.fm_tasks (title) values ('工程の再利用') returning id into task;
  perform public.fm_replace_task_plan(task, plan, 0);
  select id into strict phase from public.fm_task_phases where task_id = task;
  select id into strict step from public.fm_task_steps where task_id = task and title = '一';
  perform public.fm_upsert_focus_session(task, step, 10, stamp, now(), false);
  update public.fm_task_nodes set archived_at = now() where task_id = task;
  perform public.fm_replace_task_plan(task, plan, 0);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_task_phases where task_id = task and id <> phase and phase_key = 'outline')
    or not exists (select from public.fm_focus_sessions where node_id = step and step_id is null
      and phase_key = 'outline' and goal_ids = array[phase])
    then raise exception '退避した工程の再利用で実績が新しい工程に移った'; end if;

  perform public.fm_replace_task_tree(task, '[
    {"key":"g","title":"木の親","is_action":false,"done_criteria":"揃う"},
    {"key":"a","parent_key":"g","title":"集中","is_action":true},
    {"key":"h","title":"未使用の親","is_action":false,"done_criteria":"揃う"},
    {"key":"b","parent_key":"h","title":"未使用","is_action":true}
  ]');
  select id into strict step from public.fm_task_nodes where title = '集中';
  perform public.fm_upsert_focus_session(task, step, 25, stamp + interval '1 minute', now(), false);
  perform public.fm_replace_task_steps(task, '[{"title":"計画","minutes":20}]', '', 'normal');
  perform pg_temp.check_legacy_tree(task, 1);
  if exists (select from public.fm_task_nodes where title = '未使用の親')
    or (select count(*) from public.fm_task_nodes where title in ('木の親','集中') and archived_at is not null) <> 2
    then raise exception '旧版の入れ替えで空の AI ゴールが残ったか、実績のある枝が消えた'; end if;

  for i in 1..3 loop
    task := gen_random_uuid();
    tasks := jsonb_build_array(jsonb_build_object('id', task, 'title', '候補'));
    steps := jsonb_build_array(jsonb_build_object('task_id', task, 'title', '一歩', 'minutes', 15, 'position', 3));
    if i = 1 then
      perform public.fm_save_capture(gen_random_uuid(), tasks, steps);
    else
      insert into public.fm_calls (kind) values ('manual') returning id into call_id;
      insert into public.fm_call_items (call_id, item_group, title) values (call_id, 'task', '候補') returning id into item;
      tasks := jsonb_set(tasks, '{0,item_id}', to_jsonb(item));
      if i = 2 then
        perform public.fm_apply_call_items(call_id, array[item], tasks, steps, '[]', '[]', '{}', false);
      else
        perform public.fm_apply_call_review(call_id, array[item], tasks, steps, '[]', '[]', '[]', '{}', false);
      end if;
    end if;
    perform pg_temp.check_legacy_tree(task, 1);
  end loop;

  perform public.fm_group_create(grp, '並行テスト');
  insert into public.fm_group_tasks (group_id, scope, title) values (grp, 'team', '共有') returning id into team_task;
  perform public.fm_group_assign_task(grp, team_task, auth.uid());
  task := public.fm_group_plan_task(team_task);
  perform pg_temp.check_legacy_tree(task, 1);
  update public.fm_group_tasks set status = 'done' where id = team_task;
  perform pg_temp.check_legacy_tree(task, 1);
  if not exists (select from public.fm_task_nodes where task_id = task and done_at is not null)
    then raise exception 'チーム側で完了した一歩が同期されていない'; end if;
end $$;
rollback;
select 'task tree sync ok' as result;
