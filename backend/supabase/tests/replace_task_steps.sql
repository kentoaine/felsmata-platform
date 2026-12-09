\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-00000000000e'), ('00000000-0000-0000-0000-00000000000f');

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000e';
do $$
declare
  task uuid;
  other_task uuid;
  kept uuid;
  pending uuid;
  placement uuid;
  focus_session uuid;
  steps jsonb := '[{"title":"first","minutes":5},{"title":"second","minutes":25}]';
  original_steps jsonb;
  invalid record;
  inserted uuid[];
  returned jsonb;
begin
  insert into public.fm_tasks (title, decompose_failed) values ('再分解する', true) returning id into task;
  insert into public.fm_task_steps (task_id, title, position, done_at)
    values (task, '完了済み', 7, now()) returning id into kept;
  insert into public.fm_task_steps (task_id, title, position) values (task, '旧1', 0) returning id into pending;
  insert into public.fm_task_steps (task_id, title, position) values (task, '旧2', 20);
  insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
    values (task, pending, current_date, 'normal', now()) returning id into placement;
  insert into public.fm_focus_sessions (task_id, step_id, planned_minutes, started_at)
    values (task, pending, 15, now()) returning id into focus_session;
  select jsonb_agg(s order by s.id) into original_steps from public.fm_task_steps s where task_id = task;

  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000f', true);
  if exists (select from public.fm_replace_task_steps(task, steps, '他人の目標', 'heavy')) then
    raise exception '他人のタスクを再分解できた';
  end if;
  if exists (select from public.fm_task_steps where task_id = task) then
    raise exception '他人のタスクに呼び出し元の歩が残った';
  end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000e', true);

  for invalid in select * from (values
    (null::jsonb, 'normal'), ('null', 'normal'), ('{}', 'normal'), ('[]', 'normal'),
    ((select jsonb_agg(steps -> 0) from generate_series(1, 13)), 'normal'),
    ('[null]', 'normal'), ('[{"minutes":10}]', 'normal'), ('[{"title":42,"minutes":10}]', 'normal'),
    ('[{"title":"","minutes":10}]', 'normal'),
    (jsonb_build_array(jsonb_build_object('title', repeat('x', 121), 'minutes', 10)), 'normal'),
    ('[{"title":"x"}]', 'normal'), ('[{"title":"x","minutes":"10"}]', 'normal'),
    ('[{"title":"x","minutes":4}]', 'normal'), ('[{"title":"x","minutes":26}]', 'normal'),
    ('[{"title":"ok","minutes":10},{"title":"x","minutes":10.5}]', 'normal'),
    (steps, 'invalid'), (steps, null)
  ) as cases(payload, load) loop
    begin
      perform public.fm_replace_task_steps(task, invalid.payload, '変更', invalid.load);
      raise exception '不正な入力を受理した: %', invalid;
    exception when check_violation then null;
    end;
  end loop;

  -- 削除後に挿入できなかった場合も、元の歩とその配置が残る。
  update public.fm_task_steps set position = 2147483647 where id = kept;
  begin
    perform public.fm_replace_task_steps(task, steps, '変更', 'heavy');
    raise exception 'integer の範囲を超えて歩を追加できた';
  exception when numeric_value_out_of_range then null;
  end;
  update public.fm_task_steps set position = 7 where id = kept;
  if (select jsonb_agg(s order by s.id) from public.fm_task_steps s where task_id = task) is distinct from original_steps
    or not exists (select from public.fm_tasks where id = task and goal = '' and load = 'normal' and decompose_failed)
    or not exists (select from public.fm_placements where id = placement and step_id = pending and outcome = 'pending')
    then raise exception '他人による呼び出しか置き換えの失敗で元の記録が変わった'; end if;

  insert into public.fm_tasks (title) values ('別のタスク') returning id into other_task;
  select jsonb_agg(position order by ordinality) into returned
    from public.fm_replace_task_steps(other_task,
      (select jsonb_agg(jsonb_build_object('title', repeat('x', 120), 'minutes', 10)) from generate_series(1, 12)),
      null, 'normal') with ordinality;
  if returned is distinct from '[0,1,2,3,4,5,6,7,8,9,10,11]'::jsonb
    or not exists (select from public.fm_tasks where id = other_task and goal = '')
    then raise exception '空のタスクに12歩を登録できなかった: %', returned; end if;

  select array_agg(id order by ordinality), jsonb_agg(jsonb_build_array(title, minutes, position) order by ordinality)
    into inserted, returned from public.fm_replace_task_steps(task, steps, '最初の目標', 'heavy') with ordinality;
  if returned is distinct from '[["first",5,8],["second",25,9]]'::jsonb
    then raise exception '挿入した歩の内容または順序が違う: %', returned; end if;
  if (select array_agg(id order by position) from public.fm_task_steps where task_id = task and done_at is null)
        is distinct from inserted
    or not exists (select from public.fm_task_steps where id = kept and task_id = task and position = 7 and done_at = now())
    or (select count(*) from public.fm_task_steps where task_id = other_task) <> 12
    then raise exception '指定したタスクの未完了の歩だけを置き換えられなかった'; end if;
  if not exists (select from public.fm_tasks where id = task and goal = '最初の目標' and load = 'heavy' and not decompose_failed)
    then raise exception '再分解の成功時にタスクを更新できなかった'; end if;
  if not exists (select from public.fm_placements where id = placement and task_id = task and step_id is null and outcome = 'dropped')
    or not exists (select from public.fm_focus_sessions where id = focus_session and task_id = task and step_id is null)
    then raise exception '削除した歩の配置または集中記録が残らなかった'; end if;

  perform public.fm_replace_task_steps(task, '[{"title":"次の歩","minutes":15}]', '新しい目標', 'light');
  if not exists (select from public.fm_tasks where id = task and goal = '最初の目標' and load = 'light')
    then raise exception '再分解で入力済みの目標が変わったか、負荷が更新されなかった'; end if;
end
$$;

set local role anon;
do $$
begin
  if has_function_privilege(current_user, 'public.fm_replace_task_steps(uuid,jsonb,text,text)', 'execute') then
    raise exception 'anon に再分解の実行権限がある';
  end if;
  begin
    perform public.fm_replace_task_steps(null, '[{"title":"x","minutes":10}]', '', 'normal');
    raise exception 'anon が再分解を呼べた';
  exception when insufficient_privilege then null;
  end;
end
$$;
rollback;
select 'replace task steps ok' as result;
