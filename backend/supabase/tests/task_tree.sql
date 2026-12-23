begin;
insert into auth.users values (md5('node-owner')::uuid), (md5('node-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('node-owner')::uuid::text, true);

do $$
declare
  task uuid;
  other_task uuid;
  goal uuid;
  nested uuid;
  action uuid;
  extra uuid;
  outsider uuid;
  invalid jsonb;
  original jsonb;
  tree jsonb := '[
    {"key":"g1","title":"仕上げ","is_action":false,"done_criteria":"形になる"},
    {"key":"second","title":"届ける","is_action":true},
    {"key":"first","parent_key":"g3","title":"組み立てる","is_action":true},
    {"key":"g3","parent_key":"g2","title":"本文","is_action":false,"done_criteria":"本文が揃う"},
    {"key":"g2","parent_key":"g1","title":"中身","is_action":false,"done_criteria":"中身が揃う"}
  ]';
begin
  insert into public.fm_tasks (title) values ('木') returning id into task;
  insert into public.fm_tasks (title) values ('別の木') returning id into other_task;
  if public.fm_replace_task_tree(task, tree, '{}') is distinct from '{"nodes":5,"actions":2}'::jsonb
    then raise exception '深さ 4 の木を保存できない'; end if;
  select id into strict goal from public.fm_task_nodes where title = '仕上げ';
  select id into strict nested from public.fm_task_nodes where title = '本文';
  select id into strict action from public.fm_task_nodes where title = '組み立てる';
  if (select array_agg(title order by position) from public.fm_task_steps where task_id = task)
      is distinct from array['組み立てる','届ける']
    or exists (select from public.fm_task_steps where task_id = task and minutes <> 25)
    or not exists (select from public.fm_task_steps where id = action and position = 0)
    or exists (select from public.fm_set_node_done(goal, now(), current_date))
    then raise exception '旧版にゴールが混ざったか、行動の順序・ID・分数が違う'; end if;

  select jsonb_agg(n order by id) into original from public.fm_task_nodes n;
  for invalid in select * from (values
    (null::jsonb), ('{}'), ('[]'), ('[null]'), ('[{"key":"k","is_action":true,"title":"a","minutes":25}]'),
    (tree || (tree->0)), (tree - 2), (jsonb_set(tree, '{2,parent_key}', '"missing"')),
    (jsonb_set(tree, '{2,parent_key}', '"second"')), (jsonb_set(tree, '{0,parent_key}', '"g3"')),
    (jsonb_set(tree, '{0,done_criteria}', 'null')), (jsonb_set(tree, '{1,done_criteria}', '"基準"')),
    (jsonb_set(tree, '{2,title}', '""')), (jsonb_set(tree, '{2,is_action}', '"true"')),
    (tree || jsonb_build_object('key','bad','parent_id',other_task,'is_action',true,'title','別')),
    ((select jsonb_agg(jsonb_build_object('key','a'||n,'is_action',true,'title','書く')) from generate_series(1,41) n))
  ) v(payload) loop
    begin
      perform public.fm_replace_task_tree(task, invalid);
      raise exception '不正な木を受理した';
    exception when check_violation or invalid_parameter_value then null;
    end;
  end loop;
  if original is distinct from (select jsonb_agg(n order by id) from public.fm_task_nodes n)
     or (select count(*) from public.fm_task_steps) <> 2 then raise exception '失敗した入れ替えで木が変わった'; end if;

  begin
    perform public.fm_replace_task_tree(task, jsonb_set(tree, '{1,parent_id}', '"bad-uuid"'));
    raise exception 'UUID 以外の親 ID を受理した';
  exception when check_violation then
    if sqlerrm <> 'invalid task node' then raise; end if;
  end;
  perform public.fm_set_step_done(action, now(), current_date);
  begin
    perform public.fm_replace_task_tree(task, jsonb_set(tree, '{1,parent_id}', to_jsonb(action)));
    raise exception '保持対象の完了した行動を親にできた';
  exception when check_violation then
    if sqlerrm <> 'parent must be a retained goal' then raise; end if;
  end;

  begin
    insert into public.fm_task_nodes (task_id, parent_id, title, is_action) values (other_task, goal, '別の木の親', true);
    raise exception '同じ本人の別タスクの節を親にできた';
  exception when foreign_key_violation or check_violation then null; end;
  begin
    insert into public.fm_task_nodes (task_id, parent_id, title, is_action)
      select task, id, '行動の子', true from public.fm_task_nodes where title = '届ける';
    raise exception '行動を親にできた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_nodes set parent_id = nested where id = goal;
    raise exception '閉路を作れた';
  exception when check_violation then null; end;
  insert into public.fm_task_nodes (task_id, title, is_action, done_criteria)
    values (task, '追加のゴール', false, '見直した') returning id into extra;
  begin
    update public.fm_task_nodes set parent_id = extra where id = goal;
    raise exception '部分木の移動で深さ 5 の行動を作れた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_nodes set parent_id = case id when goal then extra else goal end where id in (extra, goal);
    raise exception '複数行の更新で閉路を作れた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_nodes set archived_at = now() where id = nested;
    raise exception '退避先に現役の子を残せた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_nodes set task_id = other_task where id = action;
    raise exception '節を別タスクに移せた';
  exception when check_violation then null; end;

  insert into public.fm_day_assignments (task_id, plan_date, minutes) values (task, current_date, 25);
  if exists (select from public.fm_day_assignments where action_count is not null)
    then raise exception '旧割当の個数を推測した'; end if;
  update public.fm_day_assignments set action_count = 2;
  update public.fm_day_assignments set action_count = 0;
  begin
    update public.fm_day_assignments set action_count = -1;
    raise exception '無効な個数を保存できた';
  exception when check_violation then null; end;

  perform set_config('request.jwt.claim.sub', md5('node-other')::uuid::text, true);
  if exists (select from public.fm_task_nodes) or exists (select from public.fm_task_time_actuals())
    or public.fm_replace_task_tree(task, tree) is not null
    or exists (select from public.fm_set_node_done(action, now(), current_date))
    then raise exception '他人の木・実績にアクセスできた'; end if;
  update public.fm_task_nodes set title = '変更' where id = action;
  if found then raise exception '別人が木を編集できた'; end if;
  delete from public.fm_task_nodes where id = action;
  if found then raise exception '別人が木を削除できた'; end if;
  insert into public.fm_tasks (title) values ('別人の木') returning id into outsider;
  begin
    insert into public.fm_task_nodes (task_id, title, is_action) values (task, '侵入', true);
    raise exception '他人のタスクに節を作れた';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.fm_task_steps (task_id, title) values (task, '旧表からの侵入');
    raise exception '旧表から他人の木に節を作れた';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.fm_task_nodes (task_id, parent_id, title, is_action) values (outsider, goal, '侵入', true);
    raise exception '他人の節を親にできた';
  exception when foreign_key_violation or check_violation or insufficient_privilege then null; end;
  begin
    insert into public.fm_focus_sessions (task_id, node_id, planned_minutes, started_at) values (outsider, action, 25, now());
    raise exception '他人の行動に実績を足せた';
  exception when insufficient_privilege then null; end;
end $$;

set local role anon;
do $$ begin
  if has_table_privilege(current_user, 'public.fm_task_nodes', 'select,insert,update,delete,truncate,references,trigger')
    or has_function_privilege(current_user, 'public.fm_replace_task_tree(uuid,jsonb,uuid[],timestamptz)', 'execute')
    or has_function_privilege(current_user, 'public.fm_set_node_done(uuid,timestamptz,date)', 'execute')
    or has_function_privilege(current_user, 'public.fm_task_time_actuals(uuid,text)', 'execute')
    then raise exception 'anon に木または実績の権限がある'; end if;
end $$;
rollback;
select 'task tree ok' as result;
