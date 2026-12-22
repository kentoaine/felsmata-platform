begin;
insert into auth.users values (md5('size-owner')::uuid), (md5('size-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('size-owner')::uuid::text, true);

do $$
declare
  task uuid;
  goal uuid;
  first_action uuid;
  second_action uuid;
  version timestamptz;
  before jsonb;
  invalid jsonb;
  tree jsonb := '[
    {"key":"g","title":"下書き","is_action":false,"done_criteria":"書き切る","phase_key":"draft"},
    {"key":"a","parent_key":"g","title":"設問を確かめる","is_action":true,"minutes":5,"minutes_source":"llm",
      "demand_cognitive":1,"demand_physical":1,"demand_emotional":2,"splittable":false,"ai_assist":"none","place":null},
    {"key":"b","parent_key":"g","title":"本文の前半を書く","is_action":true,"minutes":60,"minutes_source":"table",
      "demand_cognitive":3,"demand_physical":1,"demand_emotional":3,"splittable":true,"ai_assist":"prep","place":"work"}
  ]';
begin
  insert into public.fm_tasks (title) values ('レポート') returning id, updated_at into task, version;
  if public.fm_save_task_tree(task, tree, '{}', version, 'report', 2000, '提出済み') is distinct from '{"nodes":3,"actions":2}'::jsonb
    then raise exception '大きさの付いた木を保存できない'; end if;
  select id into strict goal from public.fm_task_nodes where task_id = task and not is_action;
  select id into strict first_action from public.fm_task_nodes where task_id = task and title = '設問を確かめる';
  select id into strict second_action from public.fm_task_nodes where task_id = task and title = '本文の前半を書く';
  if not exists (select from public.fm_task_nodes where id = first_action
      and (minutes, minutes_source, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist)
        = (5, 'llm', 1, 1, 2, false, 'none') and place is null)
    or not exists (select from public.fm_task_nodes where id = second_action
      and (minutes, minutes_source, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist)
        = (60, 'table', 3, 1, 3, true, 'prep') and place = 'work')
    or not exists (select from public.fm_task_nodes where id = goal and num_nonnulls(
      minutes, minutes_source, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist, place) = 0)
    then raise exception '行動ごとの大きさが保存されていない'; end if;
  if exists (select from public.fm_task_steps where task_id = task and minutes <> 25)
    then raise exception '旧版の一歩の分数が変わった'; end if;

  -- 改名・並べ替え・完了と取り消し・旧版の改名では、付けた大きさを残す。
  select updated_at into version from public.fm_tasks where id = task;
  perform public.fm_edit_task_node(task, second_action, version, '{"title":"本文の半分を書く","position":0}');
  update public.fm_task_steps set title = '設問を読む' where id = first_action;
  perform public.fm_set_step_done(first_action, now(), current_date);
  perform public.fm_set_step_done(first_action, null, current_date);
  if (select array_agg(minutes order by position) from public.fm_task_nodes where task_id = task and is_action)
      is distinct from array[60, 5]
    or (select array_agg(demand_cognitive order by position) from public.fm_task_nodes where task_id = task and is_action)
      is distinct from array[3, 1]
    or (select place from public.fm_task_nodes where id = second_action) is distinct from 'work'
    then raise exception '編集で大きさが消えたか入れ替わった'; end if;

  -- 本人が直した行動は同じゴールを作り直しても残り、列を持たない呼び出しも通る。
  select updated_at into version from public.fm_tasks where id = task;
  perform public.fm_save_task_tree(task,
    jsonb_build_array(jsonb_build_object('key', 'n', 'parent_id', goal, 'title', '結論を書く', 'is_action', true)),
    '{}', version, 'report', 2000, '提出済み');
  if (select count(*) from public.fm_task_nodes where id in (first_action, second_action) and archived_at is null
      and minutes in (5, 60) and splittable is not null and ai_assist is not null) <> 2
    then raise exception '部分的な作り直しで残した行動の大きさが消えた'; end if;
  if not exists (select from public.fm_task_nodes where task_id = task and title = '結論を書く' and num_nonnulls(
      minutes, minutes_source, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist, place) = 0)
    then raise exception '大きさの無い呼び出しに値を補った'; end if;

  select jsonb_agg(n order by id) into before from public.fm_task_nodes n;
  for invalid in select * from (values
    ('{"minutes":4,"minutes_source":"llm"}'::jsonb), ('{"minutes":181,"minutes_source":"llm"}'),
    ('{"minutes":"25","minutes_source":"llm"}'), ('{"minutes":25}'), ('{"minutes_source":"llm"}'),
    ('{"minutes":25,"minutes_source":"guess"}'), ('{"demand_cognitive":0}'), ('{"demand_physical":4}'),
    ('{"demand_emotional":"2"}'), ('{"splittable":"true"}'), ('{"ai_assist":"all"}'), ('{"place":"other"}'), ('{"minutes":25.5,"minutes_source":"llm"}'),
    ('{"size":"small"}'),
    ('{"is_action":false,"done_criteria":"揃う","minutes":25,"minutes_source":"llm"}')
  ) v(fields) loop
    begin
      perform public.fm_replace_task_tree(task, jsonb_build_array(
        '{"key":"k","title":"書く","is_action":true}'::jsonb || invalid,
        '{"key":"c","parent_key":"k","title":"子","is_action":true}'::jsonb));
      raise exception '不正な大きさを受理した: %', invalid;
    exception when check_violation then null; end;
  end loop;
  if before is distinct from (select jsonb_agg(n order by id) from public.fm_task_nodes n)
    then raise exception '失敗した保存で木が変わった'; end if;
end $$;

do $$
declare
  task uuid;
  outside integer;
begin
  insert into public.fm_tasks (title) values ('長い集中') returning id into task;
  for duration in 1..180 loop
    perform public.fm_upsert_focus_session(task, null, duration, now() - make_interval(secs => duration), null, false);
  end loop;
  if (select count(distinct planned_minutes) from public.fm_focus_sessions where task_id = task) <> 180
    then raise exception '1〜180分の集中を元の長さで記録できない'; end if;
  foreach outside in array array[0, 181] loop
    begin
      perform public.fm_upsert_focus_session(task, null, outside, now() + interval '2 seconds', null, false);
      raise exception '範囲外の % 分を記録できた', outside;
    exception when check_violation then null; end;
  end loop;
end $$;

-- 実績は、本人が終えた行動ごとに合算する。
do $$
declare
  task uuid;
  finished uuid;
  open_action uuid;
  unsized uuid;
  stated uuid;
  bulk uuid;
  brief uuid;
  unclassified uuid;
  started timestamptz := now() - interval '10 hours';
  tree jsonb := '[
    {"key":"a","title":"終えた","is_action":true,"minutes":20,"minutes_source":"llm"},
    {"key":"b","title":"途中","is_action":true,"minutes":20,"minutes_source":"table"},
    {"key":"c","title":"見積もりなし","is_action":true},
    {"key":"d","title":"本人の指定","is_action":true,"minutes":10,"minutes_source":"stated"},
    {"key":"e","title":"まとめて完了","is_action":true,"minutes":40,"minutes_source":"table"},
    {"key":"f","title":"計測なし","is_action":true,"minutes":15,"minutes_source":"llm"},
    {"key":"g","title":"一瞬","is_action":true,"minutes":15,"minutes_source":"llm"}
  ]';
begin
  insert into public.fm_tasks (title, kind) values ('実績', 'slides') returning id into task;
  perform public.fm_replace_task_tree(task, tree);
  select id into strict finished from public.fm_task_nodes where task_id = task and title = '終えた';
  select id into strict open_action from public.fm_task_nodes where task_id = task and title = '途中';
  select id into strict unsized from public.fm_task_nodes where task_id = task and title = '見積もりなし';
  select id into strict stated from public.fm_task_nodes where task_id = task and title = '本人の指定';
  select id into strict bulk from public.fm_task_nodes where task_id = task and title = 'まとめて完了';
  perform public.fm_finish_focus_session(task, finished, 25, started, started + interval '20 minutes', false, 120, 'timer_done');
  perform public.fm_finish_focus_session(task, finished, 50, started + interval '1 hour', started + interval '1 hour 12 minutes',
    true, 0, 'action_done');
  perform public.fm_finish_focus_session(task, open_action, 25, started + interval '2 hours', started + interval '2 hours 25 minutes',
    false, 0, 'timer_done');
  perform public.fm_finish_focus_session(task, unsized, 25, started + interval '3 hours', started + interval '3 hours 5 minutes',
    true, 0, 'action_done');
  perform public.fm_finish_focus_session(task, stated, 25, started + interval '4 hours', started + interval '4 hours 5 minutes',
    true, 0, 'action_done');
  perform public.fm_finish_focus_session(task, bulk, 25, started + interval '5 hours', started + interval '5 hours 1 minute',
    false, 0, 'stopped');
  select id into strict brief from public.fm_task_nodes where task_id = task and title = '一瞬';
  perform public.fm_finish_focus_session(task, brief, 25, started + interval '7 hours', started + interval '7 hours 59 seconds',
    true, 0, 'action_done');
  perform public.fm_finish_focus_session(task, finished, 25, started + interval '8 hours', started + interval '8 hours 50 seconds',
    false, 0, 'stopped');
  perform public.fm_finish_focus_session(task, finished, 25, started - interval '5 hours', started - interval '1 hour',
    false, 0, 'abandoned');
  perform public.fm_upsert_focus_session(task, finished, 25, started + interval '6 hours', null, false);
  perform public.fm_set_node_done(id, now(), current_date) from public.fm_task_nodes
    where task_id = task and title in ('終えた', '見積もりなし', '本人の指定', '計測なし', '一瞬');
  if (select array_agg(row(task_kind, estimated_minutes, actual_seconds)::text) from public.fm_action_actuals())
      is distinct from array['(slides,20,1800)']
    then raise exception '終えた行動の合算・停止時間・対象外の扱いが違う'; end if;

  insert into public.fm_tasks (title) values ('種類なし') returning id into unclassified;
  perform public.fm_replace_task_tree(unclassified, jsonb_build_array(tree->0));
  perform public.fm_finish_focus_session(unclassified, id, 25, started + interval '9 hours', started + interval '9 hours 10 minutes',
    true, 0, 'action_done') from public.fm_task_nodes where task_id = unclassified;
  perform public.fm_set_node_done(id, now(), current_date) from public.fm_task_nodes where task_id = unclassified;
  if (select count(*) from public.fm_action_actuals()) <> 1
    then raise exception '種類の無いタスクを実績に入れた'; end if;

  perform public.fm_complete_task(task, '{}');
  if (select count(*) from public.fm_action_actuals()) <> 1
    then raise exception 'タスクごと完了にした行動を実績に入れた'; end if;
  perform set_config('request.jwt.claim.sub', md5('size-other')::uuid::text, true);
  if exists (select from public.fm_action_actuals()) then raise exception '他人の実績を読めた'; end if;
end $$;

select set_config('request.jwt.claim.sub', md5('size-owner')::uuid::text, true);
do $$
declare
  task uuid;
  action uuid;
  started timestamptz := now() - interval '185 minutes';
  session_id uuid;
begin
  insert into public.fm_tasks(title, kind) values ('長い行動の実績', 'report') returning id into task;
  perform public.fm_replace_task_tree(task, '[{"key":"a","title":"見直す","is_action":true,"minutes":120,
    "minutes_source":"table","splittable":false,"demand_cognitive":3}]');
  select id into strict action from public.fm_task_nodes where task_id = task;
  select id into strict session_id from public.fm_upsert_focus_session(task, action, 180, started, null, false);
  for i in 1..2 loop
    perform public.fm_finish_focus_session(task, action, 180, started, now(), true, 300, 'action_done');
  end loop;
  perform public.fm_set_node_done(action, now(), current_date);
  if not exists (select from public.fm_focus_sessions where id = session_id and planned_minutes = 180 and paused_seconds = 300)
    or not exists (select from public.fm_action_actuals() where task_kind = 'report' and estimated_minutes = 120 and actual_seconds = 10800)
    or (select sum(active_seconds) from public.fm_action_history where task_id = task and action_id = action
          and kind = 'completed' and load = 'heavy') is distinct from 10800
    then raise exception '長い集中の実績・休止の控除・再送の扱いが違う'; end if;
end $$;

set local role anon;
do $$ begin
  if has_function_privilege(current_user, 'public.fm_action_actuals()', 'execute')
    then raise exception 'anon が実績を読める'; end if;
end $$;
rollback;
select 'action sizes ok' as result;
