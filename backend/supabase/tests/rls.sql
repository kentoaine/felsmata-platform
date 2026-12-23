\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
begin;
insert into public.fm_profiles (user_id) values (auth.uid());
do $$
begin
  if not exists (select from public.fm_profiles where ring_for_calls)
    then raise exception '自動着信の既定は入'; end if;
  if not exists (select from public.fm_profiles where agent_input_since = now())
    then raise exception '届いた物をすぐ使う既定は、登録した時刻から'; end if;
  update public.fm_profiles set agent_input_since = null;
  if exists (select from public.fm_profiles where agent_input_since is not null)
    then raise exception 'すぐ使うのをやめられない'; end if;
  update public.fm_profiles set ring_for_calls = false;
  update public.fm_profiles set ring_for_calls = true;
  if not exists (select from public.fm_profiles where ring_for_calls and morning_call_auto and evening_call_auto)
    then raise exception '自動着信と朝夜のおまかせは独立している'; end if;
  update public.fm_profiles set ring_for_calls = false;
  if not exists (select from public.fm_profiles where morning_call_auto and morning_call_minutes is null)
    then raise exception '朝の既定はおまかせで、停止中の時刻は空'; end if;
  if not exists (select from public.fm_profiles where evening_call_auto and evening_call_minutes is null)
    then raise exception '新規の夜の既定はおまかせで、停止中の時刻は空'; end if;
  update public.fm_profiles set evening_call_minutes = 1320, evening_call_auto = false;
  if not exists (select from public.fm_profiles where not evening_call_auto and evening_call_minutes = 1320 and morning_call_auto)
    then raise exception '夜の指定と朝のおまかせを別々に保存できない'; end if;
  if exists (select from public.fm_profiles where ai_consent_version is not null or ai_consent_at is not null)
    then raise exception '初期状態で同意がある'; end if;
  begin
    update public.fm_profiles set ai_consent_at = now();
    raise exception '版なしで同意時刻を保存できた';
  exception when check_violation then null;
  end;
  update public.fm_profiles set ai_consent_version = 'ai-v1', ai_consent_at = now();
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', true);
  if exists (select from public.fm_profiles) then raise exception '別の人の同意が見える'; end if;
  update public.fm_profiles set ai_consent_version = null, ai_consent_at = null;
  if found then raise exception '別の人の同意を変更できた'; end if;
end
$$;
rollback;
insert into public.fm_tasks (title) values ('A のタスク');
insert into public.fm_captures (capture_id) values ('00000000-0000-4000-8000-000000000001');
insert into public.fm_task_steps (task_id, title) select id, '最初の25分' from public.fm_tasks;
do $$
declare
  step public.fm_task_steps%rowtype;
  today jsonb;
  yesterday jsonb;
  finished_at timestamptz := '2026-12-07 10:25+09';
begin
  select * into strict step from public.fm_task_steps;
  perform set_config('test.placement_step_id', step.id::text, false);
  perform set_config('test.placement_task_id', step.task_id::text, false);
  today := jsonb_build_object('step_id', step.id, 'task_id', step.task_id,
                              'load', 'normal', 'placed_at', '2026-12-07 09:00+09');
  yesterday := today || '{"placed_at":"2026-12-06 09:00+09","agreed":true}';
  perform public.fm_record_placements('2026-12-06', '2026-12-06 08:00+09', jsonb_build_array(yesterday));
  perform public.fm_record_placements('2026-12-06', '2026-12-06 09:00+09', '[]');
  if not exists (select 1 from public.fm_placements where step_id = step.id and plan_date = '2026-12-06' and outcome = 'pending')
    then raise exception '開始時刻ちょうどの再計画で合意済みの配置が取り下げられた'; end if;
  perform public.fm_record_placements('2026-12-06', '2026-12-06 20:00+09', '[]');
  if not exists (select 1 from public.fm_placements where step_id = step.id and plan_date = '2026-12-06' and outcome = 'pending')
    then raise exception '夜の再計画で朝の合意済みの配置が取り下げられた'; end if;
  perform public.fm_set_step_done(step.id, finished_at, '2026-12-07');
  if not exists (select 1 from public.fm_placements where plan_date = '2026-12-06' and outcome = 'pending')
    then raise exception '今日の配置がないときの完了で前日の配置が変わった'; end if;
  perform public.fm_set_step_done(step.id, null, '2026-12-07');
  if not exists (select 1 from public.fm_placements where plan_date = '2026-12-06' and outcome = 'pending')
    then raise exception '今日の配置がないときの取り消しで前日の配置が変わった'; end if;
  perform public.fm_record_placements('2026-12-07', '2026-12-07 08:00+09', jsonb_build_array(today));
  if not exists (select 1 from public.fm_placements where step_id = step.id and plan_date = '2026-12-07'
                   and first_placed_at = placed_at and placed_at = '2026-12-07 09:00+09')
    then raise exception '初回の配置時刻を保存できなかった'; end if;
  today := today || '{"load":"heavy","placed_at":"2026-12-07 10:00+09"}';
  perform public.fm_record_placements('2026-12-07', '2026-12-07 08:30+09', jsonb_build_array(today));
  if (select count(*) from public.fm_placements) <> 2 or not exists (
    select 1 from public.fm_placements where step_id = step.id and plan_date = '2026-12-07' and outcome = 'pending'
      and first_placed_at = '2026-12-07 09:00+09' and placed_at = '2026-12-07 10:00+09'
      and load = 'heavy' and done_at is null
  ) then raise exception '再計画で当日の配置を更新できなかった'; end if;

  perform public.fm_set_step_done(step.id, finished_at, '2026-12-07');
  perform public.fm_set_step_done(step.id, finished_at + interval '1 minute', '2026-12-07');
  if not exists (select 1 from public.fm_placements where plan_date = '2026-12-07' and outcome = 'done'
                   and done_at = finished_at)
    or not exists (select 1 from public.fm_placements where plan_date = '2026-12-06' and outcome = 'pending')
    then raise exception '完了の再送で最新の配置以外か完了時刻を上書きした'; end if;
  perform public.fm_set_step_done(step.id, null, '2026-12-07');
  if not exists (select 1 from public.fm_placements where plan_date = '2026-12-07'
                   and outcome = 'pending' and done_at is null)
    then raise exception '当日の完了を取り消せなかった'; end if;
  perform public.fm_set_step_done(step.id, finished_at, '2026-12-07');
  perform public.fm_set_step_done(step.id, null, '2026-12-08');

  update public.fm_placements set outcome = 'missed' where plan_date < '2026-12-07' and outcome = 'pending';
  if not exists (select 1 from public.fm_placements where step_id = step.id and plan_date = '2026-12-06' and outcome = 'missed')
    then raise exception '前日の朝の未実行の配置を翌日に missed にできなかった'; end if;
  perform public.fm_record_placements('2026-12-07', '2026-12-07 13:00+09', jsonb_build_array(today || '{"load":"light","placed_at":"2026-12-07 14:00+09"}'));
  perform public.fm_record_placements('2026-12-06', '2026-12-06 13:00+09', jsonb_build_array(yesterday || '{"load":"light","placed_at":"2026-12-06 14:00+09"}'));
  if not exists (select 1 from public.fm_placements where plan_date = '2026-12-07' and outcome = 'done'
                   and done_at = finished_at and load = 'heavy' and placed_at = '2026-12-07 10:00+09')
    or not exists (select 1 from public.fm_placements where plan_date = '2026-12-06' and outcome = 'missed'
                   and load = 'normal' and placed_at = '2026-12-06 09:00+09')
    then raise exception '翌日の取り消しか再計画で確定した配置が変わった'; end if;
end
$$;

do $$
declare
  task_id_a uuid := current_setting('test.placement_task_id')::uuid;
  step_id_a uuid := current_setting('test.placement_step_id')::uuid;
  started timestamptz := now() - interval '25 minutes';
  session_id uuid;
  returned_id uuid;
  invalid record;
begin
  select id into strict session_id from public.fm_upsert_focus_session(task_id_a, null, 20, started, null, false);
  select id into strict returned_id from public.fm_upsert_focus_session(task_id_a, step_id_a, 25, started, now(), true);
  if returned_id <> session_id or (select count(*) from public.fm_focus_sessions) <> 1 or not exists (
    select 1 from public.fm_focus_sessions where id = session_id and ended_at = now() and completed
      and step_id = step_id_a and planned_minutes = 25
  ) then raise exception '開始と終了を同じ集中記録に保存できなかった'; end if;

  perform public.fm_upsert_focus_session(task_id_a, null, 20, started, null, false);
  if not exists (select 1 from public.fm_focus_sessions where id = session_id and ended_at = now() and completed
                   and step_id = step_id_a and planned_minutes = 25)
    then raise exception '開始の再送で集中の終了記録が変わった'; end if;

  started := now() - interval '1 hour';
  select id into strict session_id from public.fm_upsert_focus_session(task_id_a, step_id_a, 25, started, null, false);
  select id into strict returned_id from public.fm_upsert_focus_session(task_id_a, null, 25, started, now(), true);
  if returned_id <> session_id or (select count(*) from public.fm_focus_sessions where started_at = started) <> 1 or not exists (
    select 1 from public.fm_focus_sessions where id = session_id and step_id = step_id_a and ended_at = now() and completed
  ) then raise exception '終了時にステップを省くと開始時のステップを同じ集中記録に保てなかった'; end if;

  for invalid in select * from (values
    (now(), null::timestamptz, true),
    (now() - interval '24 hours 1 second', null, false),
    (now() + interval '5 minutes 1 second', null, false),
    (now(), now() - interval '1 second', false),
    (now(), now() + interval '4 hours 1 second', true)
  ) as cases(start_time, end_time, completed) loop
    begin
      insert into public.fm_focus_sessions (task_id, planned_minutes, started_at, ended_at, completed)
        values (task_id_a, 25, invalid.start_time, invalid.end_time, invalid.completed);
      raise exception '不正な集中記録を保存できた: %', invalid;
    exception when check_violation then null;
    end;
  end loop;
end
$$;

do $$
declare
  task uuid;
  kept uuid;
  replaced uuid;
  kept_block jsonb;
  replaced_block jsonb;
  other_block jsonb;
  replaced_placement uuid;
  complete_time timestamptz;
begin
  insert into public.fm_tasks (title, goal, due_at) values ('再計画するタスク', '保つ目標', now()) returning id into task;
  insert into public.fm_task_steps (task_id, title) values (task, '残す') returning id into kept;
  insert into public.fm_task_steps (task_id, title) values (task, '入れ替える') returning id into replaced;
  kept_block := jsonb_build_object('task_id', task, 'step_id', kept, 'placed_at', '2026-12-10 10:00+09', 'load', 'normal');
  replaced_block := kept_block || jsonb_build_object('step_id', replaced);
  other_block := kept_block || jsonb_build_object('task_id', current_setting('test.placement_task_id'),
                                                    'step_id', current_setting('test.placement_step_id'));
  perform public.fm_record_placements('2026-12-09', '2026-12-09 08:00+09', jsonb_build_array(kept_block, other_block));
  perform public.fm_record_placements('2026-12-10', '2026-12-10 08:00+09', jsonb_build_array(kept_block, replaced_block));
  select id into strict replaced_placement from public.fm_placements where step_id = replaced;
  perform public.fm_record_placements('2026-12-10', '2026-12-10 09:00+09', jsonb_build_array(kept_block));
  if not exists (select 1 from public.fm_placements where id = replaced_placement and outcome = 'dropped')
    or not exists (select 1 from public.fm_placements where step_id = kept and plan_date = '2026-12-10' and outcome = 'pending')
    or (select count(*) from public.fm_placements where plan_date = '2026-12-09' and outcome = 'pending') <> 2
    then raise exception '再計画で外れた当日のステップだけを取り下げられなかった'; end if;
  perform public.fm_record_placements('2026-12-10', '2026-12-10 09:15+09', '[]');
  if (select count(*) from public.fm_placements where plan_date = '2026-12-10' and outcome = 'dropped') <> 2
    then raise exception '空の再計画で当日のステップを取り下げられなかった'; end if;
  replaced_block := replaced_block || '{"placed_at":"2026-12-10 09:45+09"}';
  perform public.fm_record_placements('2026-12-10', '2026-12-10 09:30+09', jsonb_build_array(kept_block, replaced_block));
  if not exists (select 1 from public.fm_placements where id = replaced_placement and outcome = 'pending'
                   and first_placed_at = '2026-12-10 10:00+09' and placed_at = '2026-12-10 09:45+09')
    then raise exception '取り下げた配置を初回時刻を保って前倒しできなかった'; end if;
  delete from public.fm_task_steps where id = replaced and done_at is null;
  if not exists (select 1 from public.fm_placements where id = replaced_placement and step_id is null and task_id = task
                   and outcome = 'dropped' and first_placed_at = '2026-12-10 10:00+09' and placed_at = '2026-12-10 09:45+09')
    then raise exception '再分解で消したステップの配置履歴が残らなかった'; end if;

  perform public.fm_complete_task(task, '{"plan_date":"2026-12-08","title":"完了したタスク","load":"light","due_at":null}');
  select completed_at into strict complete_time from public.fm_tasks where id = task and status = 'done'
    and title = '完了したタスク' and load = 'light' and due_at is null and goal = '保つ目標';
  perform public.fm_complete_task(task, '{"plan_date":"2026-12-08"}');
  if complete_time is null or not exists (select 1 from public.fm_tasks where id = task and completed_at = complete_time)
    or (select count(*) from public.fm_placements where step_id = kept and outcome = 'dropped') <> 2
    or not exists (select 1 from public.fm_placements where task_id <> task and plan_date = '2026-12-09' and outcome = 'pending')
    then raise exception 'タスクの完了と配置の取り下げが一致しない'; end if;
  perform public.fm_record_placements('2026-12-10', '2026-12-10 09:45+09', jsonb_build_array(kept_block));
  update public.fm_placements set outcome = 'missed' where plan_date < '2026-12-11' and outcome = 'pending';
  if (select count(*) from public.fm_placements where task_id = task and outcome = 'dropped') <> 3
    or not exists (select 1 from public.fm_placements where plan_date = '2026-12-07' and outcome = 'done')
    or not exists (select 1 from public.fm_placements where plan_date = '2026-12-09' and outcome = 'missed')
    then raise exception '完了後の再計画か翌日更新で配置結果が変わった'; end if;
end
$$;
insert into public.fm_condition_daily (day, score, level, sleep_score, schedule_score, sleep_band, schedule_band)
  values ('2026-12-07', 62, 'steady', 45, 80, 'low', 'high');
do $$
begin
  begin
    insert into public.fm_condition_daily (day, score, level, sleep_score, sleep_band) values ('2026-12-08', 50, 'steady', 50, 'short');
    raise exception '知らない段階を保存できた';
  exception when check_violation then null;
  end;
  begin
    insert into public.fm_condition_daily (day, score, level, recovery_band) values ('2026-12-08', 50, 'steady', 'low');
    raise exception '点数のない軸に段階を保存できた';
  exception when check_violation then null;
  end;
end
$$;
do $$ begin perform public.fm_mcp_pairing_offer(encode(extensions.digest('PAIRA', 'sha256'), 'hex')); end $$;

do $$
declare
  colors text[] := array['#3EC5AD', '#887DDD', '#7491D0', '#C94EB9', '#E97660'];
  call uuid;
  open_call uuid;
  other_call uuid;
  task_item uuid;
  memory_item uuid;
  plan_item uuid;
  open_item uuid;
  new_task uuid := gen_random_uuid();
  existing int;
  applied int;
  ended timestamptz;
  tasks jsonb;
  steps jsonb;
  memories jsonb;
  plan_memory jsonb;
  plans jsonb;
begin
  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'task', '通話のタスク') returning id into task_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'memory', '長く覚えること') returning id into memory_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'plan', '予定を動かす') returning id into plan_item;
  select count(*) into existing from public.fm_categories;
  tasks := jsonb_build_array(jsonb_build_object('item_id', task_item, 'id', new_task, 'title', '通話のタスク',
                                                'category', '通話の区分', 'due_at', null, 'goal', '出し終える'));
  steps := jsonb_build_array(
    jsonb_build_object('task_id', new_task, 'title', '通話のタスク（1/2）', 'minutes', 25, 'position', 0),
    jsonb_build_object('task_id', new_task, 'title', '通話のタスク（2/2）', 'minutes', 25, 'position', 1));
  memories := jsonb_build_array(jsonb_build_object('item_id', memory_item, 'kind', 'long', 'body', '長く覚えること',
                                                   'expires_at', null, 'category', null));
  plan_memory := jsonb_build_object('item_id', plan_item, 'kind', 'short', 'body', '予定を動かす',
                                    'expires_at', now() + interval '2 days', 'category', null);
  plans := jsonb_build_array(jsonb_build_object('item_id', plan_item, 'task_title', 'A のタスク', 'due_at', '2026-12-20 09:00+09'));

  if public.fm_apply_call_items(call, array[task_item, gen_random_uuid()], tasks, steps, '[]', memories, colors, true) is not null
    then raise exception '通話の項目でない ID が混ざった反映が通った'; end if;
  if public.fm_apply_call_items(call, array[task_item, memory_item], tasks, steps, '[]', '[]', colors, true) is not null
    then raise exception '内容の欠けた反映が通った'; end if;
  begin
    perform public.fm_apply_call_items(call, array[task_item, memory_item], tasks,
                                       jsonb_build_array(steps -> 0 || '{"minutes":3}'), '[]', memories, colors, true);
    raise exception '範囲外の所要時間で反映できた';
  exception when check_violation then null;
  end;
  if exists (select 1 from public.fm_call_items where call_id = call and accepted is not null)
    or exists (select 1 from public.fm_tasks where source = 'call')
    or exists (select 1 from public.fm_memories where call_id = call)
    or exists (select 1 from public.fm_categories where name = '通話の区分')
    or (select ended_at from public.fm_calls where id = call) is not null
    then raise exception '失敗した反映で書き込みが残った'; end if;

  if public.fm_apply_call_items(call, array[task_item, memory_item], tasks, steps, '[]', memories, colors, true) <> 2
    then raise exception '反映した件数が違う'; end if;
  if not exists (
    select 1 from public.fm_tasks t join public.fm_categories c on c.id = t.category_id
    where t.id = new_task and t.status = 'open' and t.source = 'call' and t.goal = '出し終える' and t.decompose_failed
      and c.name = '通話の区分' and c.color = colors[existing % 5 + 1] and c.position = existing
  ) or (select count(*) from public.fm_task_steps where task_id = new_task) <> 2
    or not exists (select 1 from public.fm_memories where call_id = call and kind = 'long' and expires_at is null)
    or (select accepted from public.fm_call_items where id = plan_item) is distinct from false
    or (select ended_at from public.fm_calls where id = call) is null
    then raise exception '通話の確認結果を反映できなかった'; end if;
  select ended_at into strict ended from public.fm_calls where id = call;

  applied := public.fm_apply_call_items(call, array[task_item, memory_item], tasks, steps, '[]', memories, colors, true);
  if applied <> 2
    or (select count(*) from public.fm_tasks where source = 'call') <> 1
    or (select count(*) from public.fm_memories where call_id = call) <> 1
    then raise exception '反映の再送で二重に書いた'; end if;
  if not exists (select 1 from public.fm_tasks where id = new_task and decompose_failed)
    then raise exception '反映の再送で未分解のタスクの印が消えた'; end if;

  applied := public.fm_apply_call_items(call, array[plan_item], '[]', '[]', plans, jsonb_build_array(plan_memory), colors, true);
  if applied <> 1
    or not exists (select 1 from public.fm_tasks where title = 'A のタスク' and due_at = '2026-12-20 09:00+09')
    or (select count(*) from public.fm_memories where call_id = call and kind = 'short') <> 1
    or (select ended_at from public.fm_calls where id = call) <> ended
    then raise exception '見送った予定を選び直して反映できなかった'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into open_call;
  insert into public.fm_call_items (call_id, item_group, title) values (open_call, 'memory', '終えずに覚える') returning id into open_item;
  applied := public.fm_apply_call_items(open_call, array[open_item], '[]', '[]', '[]',
                                        jsonb_build_array(memories -> 0 || jsonb_build_object('item_id', open_item)), colors, false);
  if applied <> 1
    or (select accepted from public.fm_call_items where id = open_item) is not true
    or (select ended_at from public.fm_calls where id = open_call) is not null
    then raise exception '通話を終えない反映で終了時刻が入った'; end if;

  insert into public.fm_calls (kind) values ('manual') returning id into other_call;
  insert into public.fm_call_items (call_id, item_group, title) values (other_call, 'task', 'B から触れない') returning id into open_item;
  perform set_config('test.call_id', other_call::text, false);
  perform set_config('test.call_item_id', open_item::text, false);
  delete from public.fm_tasks where source = 'call';
end
$$;

-- 通話の置き直しは、題名ではなく抽出が指したタスクの id で動き、始める時刻（planned_at）も入る。
do $$
declare
  colors text[] := array['#3EC5AD', '#887DDD', '#7491D0', '#C94EB9', '#E97660'];
  call uuid;
  plan_item uuid;
  task_item uuid;
  target uuid;
  new_task uuid := gen_random_uuid();
  due timestamptz;
begin
  select id, due_at into strict target, due from public.fm_tasks where title = 'A のタスク';
  perform set_config('test.a_task_id', target::text, false);
  insert into public.fm_calls (kind) values ('manual') returning id into call;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'plan', '19時から25分') returning id into plan_item;
  insert into public.fm_call_items (call_id, item_group, title) values (call, 'task', '新しい課題') returning id into task_item;
  if public.fm_apply_call_items(call, array[plan_item, task_item],
       jsonb_build_array(jsonb_build_object('item_id', task_item, 'id', new_task, 'title', '新しい課題', 'category', null,
                                            'due_at', '2026-12-14 23:59+09', 'planned_at', '2026-12-09 20:00+09', 'goal', '')),
       jsonb_build_array(jsonb_build_object('task_id', new_task, 'title', '新しい課題', 'minutes', 25, 'position', 0)),
       jsonb_build_array(jsonb_build_object('item_id', plan_item, 'task_id', target, 'task_title', '題名の違う呼び方',
                                            'due_at', null, 'planned_at', '2026-12-09 19:00+09')),
       jsonb_build_array(jsonb_build_object('item_id', plan_item, 'kind', 'short', 'body', '19時から25分',
                                            'expires_at', now() + interval '2 days', 'category', null)),
       colors, true) <> 2
    then raise exception 'id で指した置き直しを反映できなかった'; end if;
  if (select planned_at from public.fm_tasks where id = target) is distinct from '2026-12-09 19:00+09'::timestamptz
    or (select due_at from public.fm_tasks where id = target) is distinct from due
    then raise exception '始める時刻だけの置き直しで、締切が変わったか時刻が入らなかった'; end if;
  if (select planned_at from public.fm_tasks where id = new_task) is distinct from '2026-12-09 20:00+09'::timestamptz
    then raise exception '通話で作ったタスクに始める時刻が入らなかった'; end if;
  delete from public.fm_tasks where id = new_task;
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$
begin
  if (select count(*) from public.fm_tasks) <> 0 then raise exception 'B に A のタスクが見えている'; end if;
  perform first_placed_at from public.fm_placements;
  if found then raise exception 'B に A の初回配置時刻が見えている'; end if;
  if (select count(*) from public.fm_mcp_grants) <> 0 then raise exception 'B に A の接続が見えている'; end if;
  if exists (select 1 from public.fm_condition_daily) then raise exception 'B に A の余裕の目安が見えている'; end if;
  begin
    insert into public.fm_condition_daily (user_id, day, score, level, sleep_score, sleep_band)
      values ('00000000-0000-0000-0000-00000000000a', '2026-12-09', 40, 'low', 30, 'low');
    raise exception 'B が A の余裕の目安を書けてしまった';
  exception when insufficient_privilege then null;
  end;
  update public.fm_condition_daily set sleep_band = 'high';
  if found then raise exception 'B が A の段階を書き換えた'; end if;
  begin
    insert into public.fm_tasks (user_id, title) values ('00000000-0000-0000-0000-00000000000a', '他人として書く');
    raise exception 'B が A として書けてしまった';
  exception when insufficient_privilege then null;
  end;
  if exists (select from public.fm_captures) then raise exception 'B に A の録音が見えている'; end if;
  begin
    insert into public.fm_captures (user_id, capture_id) values
      ('00000000-0000-0000-0000-00000000000a', '00000000-0000-4000-8000-000000000002');
    raise exception 'B が A として録音を書けた';
  exception when insufficient_privilege then null;
  end;
  update public.fm_tasks set title = '書き換え';
  if found then raise exception 'B が A のタスクを更新できた'; end if;
  if public.fm_apply_call_items(current_setting('test.call_id')::uuid, array[current_setting('test.call_item_id')::uuid],
       '[]', '[]', '[]', '[]', array['#3EC5AD'], true) is not null
    then raise exception 'B が A の通話の項目を反映できた'; end if;
  if public.fm_apply_call_items(current_setting('test.call_id')::uuid, '{}', '[]', '[]', '[]', '[]', array['#3EC5AD'], true) <> 0
    then raise exception 'B の空の反映が 0 件にならなかった'; end if;
  declare
    b_call uuid;
    b_item uuid;
  begin
    insert into public.fm_calls (kind) values ('manual') returning id into b_call;
    insert into public.fm_call_items (call_id, item_group, title) values (b_call, 'plan', 'A のタスクを動かす') returning id into b_item;
    perform public.fm_apply_call_items(b_call, array[b_item], '[]', '[]',
      jsonb_build_array(jsonb_build_object('item_id', b_item, 'task_id', current_setting('test.a_task_id')::uuid,
                                           'due_at', '2027-01-01 09:00+09', 'planned_at', '2027-01-01 09:00+09')),
      jsonb_build_array(jsonb_build_object('item_id', b_item, 'kind', 'short', 'body', 'A のタスクを動かす',
                                           'expires_at', now() + interval '2 days', 'category', null)),
      array['#3EC5AD'], true);
  end;
end
$$;

-- B は A と同じ録音 ID を使える。ステップ登録に失敗した場合は親と録音 ID も巻き戻る。
do $$
declare
  capture uuid := '00000000-0000-4000-8000-000000000001';
  task uuid := '00000000-0000-4000-8000-000000000002';
  tasks jsonb := jsonb_build_array(jsonb_build_object('id', task, 'title', 'B のタスク'));
  step jsonb := jsonb_build_object('task_id', task, 'title', 'B のステップ', 'position', 0);
begin
  begin
    perform public.fm_save_capture(capture, tasks, jsonb_build_array(step || '{"minutes":1}'));
    raise exception '範囲外の所要時間が通った';
  exception when check_violation then null;
  end;
  if exists (select from public.fm_tasks) or exists (select from public.fm_captures) then
    raise exception '失敗した登録のタスクまたは録音 ID が残った';
  end if;
  if not public.fm_save_capture(capture, tasks, jsonb_build_array(step || '{"minutes":25}')) then
    raise exception '失敗した録音を再登録できない';
  end if;
  if (select count(*) from public.fm_task_steps where task_id = task) <> 1 then
    raise exception '再試行でステップが登録されなかった';
  end if;
  delete from public.fm_tasks where id = task;
  if public.fm_save_capture(capture, tasks, jsonb_build_array(step || '{"minutes":25}'))
    or exists (select from public.fm_tasks) then raise exception '削除済みのタスクが再登録された'; end if;
end
$$;

do $$
declare
  own_task uuid;
  own_step uuid;
  other_own_task uuid;
  first_placed timestamptz;
begin
  insert into public.fm_tasks (title) values ('B のタスク') returning id into own_task;
  insert into public.fm_task_steps (task_id, title) values (own_task, 'B のステップ') returning id into own_step;
  insert into public.fm_tasks (title) values ('B の別のタスク') returning id into other_own_task;
  if exists (select 1 from public.fm_upsert_focus_session(current_setting('test.placement_task_id')::uuid,
                   null, 25, now(), null, false))
    or exists (select 1 from public.fm_upsert_focus_session(own_task,
                   current_setting('test.placement_step_id')::uuid, 25, now(), null, false))
    or exists (select 1 from public.fm_upsert_focus_session(other_own_task, own_step, 25, now(), null, false))
    then raise exception 'B が他人のタスクか所属の違うステップで集中を書けた'; end if;
  if exists (select 1 from public.fm_focus_sessions) then raise exception 'B の不正な集中記録が残った'; end if;
  begin
    insert into public.fm_placements (user_id, task_id, step_id, plan_date, load, placed_at)
      values ('00000000-0000-0000-0000-00000000000a', own_task, own_step, '2026-12-07', 'light', now());
    raise exception 'B が A として配置を書けた';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
      values (other_own_task, own_step, '2026-12-07', 'light', now());
    raise exception 'B が所属タスクの違う自分のステップに配置を書けた';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
      values (current_setting('test.placement_task_id')::uuid, current_setting('test.placement_step_id')::uuid,
              '2026-12-07', 'light', now());
    raise exception 'B が A のステップに配置を書けた';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.fm_placements (task_id, plan_date, load, placed_at)
      values (current_setting('test.placement_task_id')::uuid, '2026-12-07', 'light', now());
    raise exception 'B が A のタスクにステップなしで配置を書けた';
  exception when insufficient_privilege then null;
  end;
  perform public.fm_record_placements('2026-12-20', '2026-12-20 08:00+09', jsonb_build_array(jsonb_build_object(
    'task_id', current_setting('test.placement_task_id'), 'step_id', current_setting('test.placement_step_id'),
    'load', 'light', 'placed_at', now()
  )));
  if exists (select 1 from public.fm_placements) then raise exception 'RPC で A のステップを B の配置として書けた'; end if;
  if exists (select 1 from public.fm_set_step_done(current_setting('test.placement_step_id')::uuid, now(), '2026-12-07'))
    then raise exception 'B が A のステップを完了にできた'; end if;

  insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
    values (own_task, own_step, '2026-12-07', 'light', '2026-12-07 09:00+09')
    returning first_placed_at into first_placed;
  if first_placed is distinct from timestamptz '2026-12-07 09:00+09'
    then raise exception '直接追加した配置の初回時刻が placed_at と一致しない'; end if;
end
$$;

do $$
declare
  own_task uuid;
  placement_id uuid;
  original_time timestamptz := '2026-12-21 09:00+09';
  first_placed timestamptz;
begin
  insert into public.fm_tasks (title) values ('初回時刻を確認するタスク') returning id into own_task;
  insert into public.fm_placements (task_id, plan_date, load, placed_at, first_placed_at)
    values (own_task, '2026-12-21', 'light', original_time, original_time - interval '1 hour')
    returning id, first_placed_at into strict placement_id, first_placed;
  if first_placed is distinct from original_time
    then raise exception '本人が INSERT で placed_at と異なる初回時刻を指定できた'; end if;

  update public.fm_placements set first_placed_at = original_time + interval '1 hour'
    where id = placement_id returning first_placed_at into strict first_placed;
  if first_placed is distinct from original_time
    then raise exception '本人が UPDATE で配置の初回時刻を書き換えられた'; end if;
end
$$;

reset role;
set role anon;
do $$
declare
  v jsonb;
  request uuid;
begin
  begin
    perform count(*) from public.fm_tasks;
    raise exception 'anon がテーブルを読めた';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from public.fm_placements;
    raise exception 'anon が配置を読めた';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.fm_record_placements('2026-12-07', '2026-12-07 08:00+09', '[]');
    raise exception 'anon が計画の記録を呼べた';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.fm_set_step_done(current_setting('test.placement_step_id')::uuid, now(), '2026-12-07');
    raise exception 'anon がステップの完了を呼べた';
  exception when insufficient_privilege then null;
  end;
  if has_function_privilege(current_user, 'public.fm_task_actuals(integer)', 'execute') then
    raise exception 'anon にタスクの実績を読む関数の実行権限がある';
  end if;
  begin
    perform public.fm_task_actuals(1);
    raise exception 'anon がタスクの実績を読めた';
  exception when insufficient_privilege then null;
  end;
  if has_function_privilege(current_user, 'public.fm_upsert_focus_session(uuid,uuid,integer,timestamptz,timestamptz,boolean,integer)', 'execute') then
    raise exception 'anon に集中の記録を更新する関数の実行権限がある';
  end if;
  begin
    perform public.fm_upsert_focus_session(current_setting('test.placement_task_id')::uuid, null, 25, now(), null, false, 0);
    raise exception 'anon が集中の記録を更新できた';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.fm_apply_call_items(current_setting('test.call_id')::uuid, '{}', '[]', '[]', '[]', '[]', '{}', false);
    raise exception 'anon が通話の反映を呼べた';
  exception when insufficient_privilege then null;
  end;
  request := public.fm_oauth_begin('client-a', 'AI エージェント', 'https://agent.example/cb', repeat('c', 43), null, 'schedule');
  if public.fm_oauth_approve(request, encode(extensions.digest('PAIRA', 'sha256'), 'hex'), 'code-a') ->> 'status' <> 'ok'
    then raise exception '確認コードで A に結びつけられなかった'; end if;
  if public.fm_oauth_exchange('code-a', 'client-a', 'https://agent.example/cb', repeat('c', 43), 'access-a', 'refresh-a') ? 'error'
    then raise exception '認可コードをトークンに換えられなかった'; end if;
  v := public.fm_mcp_tasks('access-a');
  if jsonb_array_length(v) <> 1 or v -> 0 -> 'steps' -> 0 ->> 'minutes' <> '25' then raise exception 'MCP のタスクが違う: %', v; end if;
  begin
    perform public.fm_mcp_tasks('wrong');
    raise exception '間違ったトークンが通った';
  exception when invalid_authorization_specification then null;
  end;
  perform public.fm_mcp_add_task('access-a', '外部 AI から');
end
$$;
reset role;
do $$
begin
  if exists (select 1 from public.fm_placements where plan_date = '2026-12-20')
    then raise exception 'B が RPC で A の配置を書けた'; end if;
  if exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name = 'fm_placements'
      and column_name not in ('id', 'user_id', 'plan_date', 'task_id', 'step_id', 'load', 'placed_at', 'first_placed_at',
                              'outcome', 'done_at', 'created_at', 'updated_at', 'place_kind', 'place_name',
                              'part_index', 'planned_minutes', 'agreed')
  ) then raise exception '配置に一片・合意・行動記録・場所の既存列以外の情報がある'; end if;
  if (select count(*) from public.fm_tasks where status = 'inbox' and source = 'mcp') <> 1 then raise exception 'MCP の追加が Inbox に入っていない'; end if;
  if exists (select from public.fm_mcp_grants where client_id = 'client-a' and last_schedule_read_at is not null)
    then raise exception 'タスク一覧や候補の追加で予定の読取時刻が付いた'; end if;
  if exists (select 1 from public.fm_tasks where source <> 'call' and decompose_failed)
    then raise exception '通話以外で作ったタスクに再分解の印が付いた'; end if;
  if exists (select 1 from public.fm_call_items where id = current_setting('test.call_item_id')::uuid and accepted is not null)
    or exists (select 1 from public.fm_calls where id = current_setting('test.call_id')::uuid and ended_at is not null)
    then raise exception 'B の反映で A の通話が変わった'; end if;
  if exists (select 1 from public.fm_tasks where id = current_setting('test.a_task_id')::uuid
               and (planned_at = '2027-01-01 09:00+09' or due_at = '2027-01-01 09:00+09'))
    then raise exception 'B が id を指して A のタスクの締切や始める時刻を動かせた'; end if;
end
$$;
-- Notion のトークンは本人だけが読める。同じ取り込み元の行は本人の中で一度だけ入る。
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into public.fm_notion_tokens (access_token, bot_id) values ('notion-a', 'bot-a');
insert into public.fm_tasks (title, external_id) values ('Notion から', 'notion:p-1');
do $$
begin
  begin
    insert into public.fm_tasks (title, external_id) values ('二重', 'notion:p-1');
    raise exception '同じ取り込み元の行が二重に入った';
  exception when unique_violation then null;
  end;
end
$$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$
begin
  if exists (select 1 from public.fm_notion_tokens) then raise exception 'B に A の Notion のトークンが見えている'; end if;
  begin
    insert into public.fm_notion_tokens (user_id, access_token, bot_id) values ('00000000-0000-0000-0000-00000000000a', 'x', 'x');
    raise exception 'B が A として Notion のトークンを書けた';
  exception when insufficient_privilege then null;
  end;
  update public.fm_notion_tokens set access_token = 'x';
  if found then raise exception 'B が A の Notion のトークンを書き換えた'; end if;
  insert into public.fm_tasks (title, external_id) values ('B の Notion', 'notion:p-1');
  delete from public.fm_tasks where external_id = 'notion:p-1';
end
$$;
reset role;
do $$
begin
  if (select access_token from public.fm_notion_tokens) <> 'notion-a'
    or not exists (select 1 from public.fm_tasks where external_id = 'notion:p-1' and title = 'Notion から')
    then raise exception 'B の操作で A の Notion の接続か取り込みが変わった'; end if;
end
$$;
select 'rls ok' as result;
