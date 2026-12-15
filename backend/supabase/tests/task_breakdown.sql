\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-00000000000e'), ('00000000-0000-0000-0000-00000000000f');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000e';
do $$
declare
  task uuid;
  other_task uuid;
  foreign_task uuid;
  foreign_phase uuid;
  own_phase uuid;
  plan jsonb;
  returned jsonb;
  done_minutes int;
  invalid jsonb;
  phase_total int;
  step_total int;
begin
  insert into public.fm_tasks (title) values ('発表スライド') returning id into task;
  insert into public.fm_tasks (title) values ('別のタスク') returning id into other_task;

  plan := jsonb_build_object('kind', 'slides', 'quantity', 20, 'estimate_minutes', 60, 'estimate_source', 'table',
    'estimate_scale', null, 'load', 'heavy', 'goal', '発表の目標',
    'phases', jsonb_build_array(
      jsonb_build_object('key', 'outline', 'title', '構成を決める', 'todo', '話の順番を決める', 'minutes', 30, 'base_minutes', 30,
        'load', 'heavy', 'position', 0, 'skipped', false),
      jsonb_build_object('key', 'build', 'title', '作る', 'todo', '', 'minutes', 30, 'base_minutes', 30,
        'load', 'normal', 'position', 1, 'skipped', false)),
    'steps', jsonb_build_array(
      jsonb_build_object('phase_key', 'outline', 'title', '構成(1/2)', 'minutes', 15),
      jsonb_build_object('phase_key', 'outline', 'title', '構成(2/2)', 'minutes', 15),
      jsonb_build_object('phase_key', 'build', 'title', '作る(1/2)', 'minutes', 15),
      jsonb_build_object('phase_key', 'build', 'title', '作る(2/2)', 'minutes', 15)));

  plan := plan || '{"estimate_before_actuals":40}';
  returned := public.fm_replace_task_plan(task, plan, 0);
  if returned is distinct from '{"steps":4}'::jsonb then raise exception '計画を保存できなかった: %', returned; end if;
  if not exists (select from public.fm_tasks where id = task and kind = 'slides' and quantity = 20
      and estimate_minutes = 60 and estimate_before_actuals = 40 and estimate_source = 'table' and estimate_scale is null and load = 'heavy'
      and goal = '発表の目標' and not decompose_failed)
    then raise exception 'タスクの類型・見積もりが書かれなかった'; end if;
  if (select count(*) from public.fm_task_steps where task_id = task and phase_id is not null) <> 4
    then raise exception '歩が工程に結び付かなかった'; end if;

  -- 完了した歩は作り直しのあとも残り、完了分と未完了分の合計が見積もりに合う。
  update public.fm_task_steps set done_at = now() where task_id = task and title in ('構成(1/2)', '構成(2/2)', '作る(1/2)');
  select coalesce(sum(minutes), 0) into done_minutes from public.fm_task_steps where task_id = task and done_at is not null;
  if done_minutes <> 45 then raise exception '完了した分数が想定と違う: %', done_minutes; end if;
  plan := jsonb_set(plan, '{steps}', jsonb_build_array(
    jsonb_build_object('phase_key', 'build', 'title', '作る(残り)', 'minutes', 15)));
  returned := public.fm_replace_task_plan(task, plan, done_minutes);
  if returned is distinct from '{"steps":1}'::jsonb then raise exception '作り直しに失敗した: %', returned; end if;
  select coalesce(sum(minutes), 0) into step_total from public.fm_task_steps where task_id = task;
  if step_total <> 60 or (select count(*) from public.fm_task_steps where task_id = task and done_at is not null) <> 3
    or (select min(position) from public.fm_task_steps where task_id = task and title = '作る(残り)')
       <= (select max(position) from public.fm_task_steps where task_id = task and done_at is not null)
    then raise exception '作り直し後の歩の合計または順序が違う: %', step_total; end if;
  select coalesce(sum(minutes), 0) into phase_total from public.fm_task_phases where task_id = task;
  if abs(phase_total - step_total) > 5 * 2 then raise exception '工程と歩の合計が合わない'; end if;

  -- 完了の歩が結び付いた工程は、計画から外れても残る。完了の歩が無い工程は消える。
  plan := jsonb_set(jsonb_set(plan, '{phases}', jsonb_build_array(plan -> 'phases' -> 1)), '{steps}',
    jsonb_build_array(jsonb_build_object('phase_key', 'build', 'title', '作る(残り2)', 'minutes', 15)));
  perform public.fm_replace_task_plan(task, plan, done_minutes);
  if (select count(*) from public.fm_task_phases where task_id = task) <> 2
    then raise exception '完了の歩が残る工程が消えた'; end if;
  if (select position from public.fm_task_phases where task_id = task and phase_key = 'outline')
     <= (select position from public.fm_task_phases where task_id = task and phase_key = 'build')
    then raise exception '計画から外れて残った工程が、計画の工程より前に並んだ'; end if;
  -- 完了の歩が無い工程は、計画から外れると消える。
  perform public.fm_replace_task_plan(other_task, jsonb_set(plan, '{steps}',
    jsonb_build_array(jsonb_build_object('phase_key', 'build', 'title', 'x', 'minutes', 15))), 0);
  perform public.fm_replace_task_plan(other_task, jsonb_set(jsonb_set(plan, '{phases}', jsonb_build_array(
      jsonb_build_object('key', 'other', 'title', '別', 'todo', '', 'minutes', 15, 'base_minutes', 15,
        'load', 'normal', 'position', 0, 'skipped', false))),
    '{steps}', jsonb_build_array(jsonb_build_object('phase_key', 'other', 'title', 'y', 'minutes', 15))), 0);
  if exists (select from public.fm_task_phases where task_id = other_task and phase_key = 'build')
    or not exists (select from public.fm_task_phases where task_id = other_task and phase_key = 'other')
    then raise exception '完了の歩が無い工程が残ったか、新しい工程が無い'; end if;

  -- 完了済みの分数が合わなければ、何も変えずに conflict を返す。
  select count(*) into step_total from public.fm_task_steps where task_id = task;
  returned := public.fm_replace_task_plan(task, plan || '{"estimate_before_actuals":90}', done_minutes + 5);
  if returned is distinct from '{"conflict":true}'::jsonb
    or (select estimate_before_actuals from public.fm_tasks where id = task) is distinct from 40
    or (select count(*) from public.fm_task_steps where task_id = task) <> step_total
    then raise exception '完了分の不一致で conflict にならなかった: %', returned; end if;

  -- 無いタスクは null。
  if public.fm_replace_task_plan(gen_random_uuid(), plan, 0) is not null then raise exception '無いタスクが null でなかった'; end if;

  -- 不正な計画は断る。
  for invalid in select * from (values
    (null::jsonb), ('null'::jsonb), ('[]'::jsonb), ('{}'::jsonb),
    (plan - 'kind'), (jsonb_set(plan, '{kind}', '"Bad Kind"')), (jsonb_set(plan, '{quantity}', '0')),
    (jsonb_set(plan, '{quantity}', '1.5')), (jsonb_set(plan, '{estimate_minutes}', '4')),
    (jsonb_set(plan, '{estimate_minutes}', '2401')), (jsonb_set(plan, '{estimate_source}', '"guess"')),
    (plan || '{"estimate_before_actuals":4}'), (plan || '{"estimate_before_actuals":2401}'),
    (plan || '{"estimate_before_actuals":1.5}'), (plan || '{"estimate_before_actuals":"20"}'),
    (jsonb_set(plan, '{load}', '"huge"')), (jsonb_set(plan, '{goal}', '1')),
    (jsonb_set(plan, '{phases}', '[]')),
    (jsonb_set(plan, '{phases}', (select jsonb_agg(plan -> 'phases' -> 0) from generate_series(1, 2)))),
    (jsonb_set(plan, '{phases}', (select jsonb_agg(jsonb_set(plan -> 'phases' -> 0, '{key}', to_jsonb('k' || n))) from generate_series(1, 13) n))),
    (jsonb_set(plan, '{phases,0,title}', to_jsonb(repeat('x', 61)))),
    (jsonb_set(plan, '{phases,0,todo}', to_jsonb(repeat('x', 121)))),
    (jsonb_set(plan, '{phases,0,minutes}', '2401')),
    (jsonb_set(plan, '{phases,0,load}', '"huge"')),
    (jsonb_set(plan, '{steps}', '[]')),
    (jsonb_set(plan, '{steps}', (select jsonb_agg(plan -> 'steps' -> 0) from generate_series(1, 121)))),
    (jsonb_set(plan, '{steps,0,minutes}', '4')), (jsonb_set(plan, '{steps,0,minutes}', '26')),
    (jsonb_set(plan, '{steps,0,minutes}', '10.5')), (jsonb_set(plan, '{steps,0,phase_key}', '"missing"')),
    (jsonb_set(plan, '{steps,0,title}', to_jsonb(repeat('x', 121))))
  ) as cases(payload) loop
    begin
      perform public.fm_replace_task_plan(task, invalid, done_minutes);
      raise exception '不正な計画を受理した: %', invalid;
    exception when check_violation then null;
    end;
  end loop;
  begin
    perform public.fm_replace_task_plan(task, plan, null);
    raise exception '完了分が null の呼び出しを受理した';
  exception when check_violation then null;
  end;
  begin
    perform public.fm_replace_task_plan(task, jsonb_set(plan, '{steps}', (select jsonb_agg(plan -> 'steps' -> 0) from generate_series(1, 120))), done_minutes);
  exception when check_violation then raise exception '120歩を断った';
  end;

  -- 他人のタスクは計画できず、他人の工程を自分の歩に結び付けることもできない。
  select id into own_phase from public.fm_task_phases where task_id = task limit 1;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000f', true);
  if public.fm_replace_task_plan(task, plan, 0) is not null then raise exception '他人のタスクを計画できた'; end if;
  insert into public.fm_tasks (title) values ('他人のタスク') returning id into foreign_task;
  begin
    insert into public.fm_task_phases (task_id, phase_key, title, minutes, base_minutes)
      values (task, 'intruder', '侵入', 5, 5);
    raise exception '他人のタスクに工程を作れた';
  exception when insufficient_privilege then null;
  end;
  insert into public.fm_task_phases (task_id, phase_key, title, minutes, base_minutes)
    values (foreign_task, 'mine', '自分の工程', 5, 5) returning id into foreign_phase;
  begin
    insert into public.fm_task_steps (task_id, phase_id, title, minutes) values (foreign_task, own_phase, 'x', 5);
    raise exception '他人の工程を歩に結び付けられた';
  exception when insufficient_privilege then null;
  end;
  insert into public.fm_tasks (title) values ('同じ利用者の別のタスク') returning id into other_task;
  begin
    insert into public.fm_task_steps (task_id, phase_id, title, minutes) values (other_task, foreign_phase, 'x', 5);
    raise exception '別のタスクの工程を歩に結び付けられた';
  exception when insufficient_privilege then null;
  end;
  if exists (select from public.fm_task_phases where task_id = task) then raise exception '他人の工程が見える'; end if;
end
$$;

set local role anon;
do $$
begin
  if has_function_privilege(current_user, 'public.fm_replace_task_plan(uuid,jsonb,integer)', 'execute') then
    raise exception 'anon に計画の実行権限がある';
  end if;
  if has_table_privilege(current_user, 'public.fm_task_phases', 'select')
    or has_table_privilege(current_user, 'public.fm_task_kind_weights', 'select') then
    raise exception 'anon が新しい表を読める';
  end if;
end
$$;
rollback;
select 'task breakdown ok' as result;
