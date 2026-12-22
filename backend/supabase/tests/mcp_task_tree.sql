do $$
declare
  token text := pg_temp.h('access-live');
  today date := fm_private.group_plan_day(now());
  task uuid;
  goal uuid := gen_random_uuid();
  branch uuid := gen_random_uuid();
  leaf uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  plan jsonb;
  r jsonb;
  listed jsonb;
  since timestamptz;
  allowed text[] := array['id', 'parent_id', 'title', 'done_criteria', 'is_action', 'position', 'done'];
begin
  reset role;
  if has_function_privilege('authenticated', 'fm_private.mcp_task_nodes(uuid,uuid)', 'execute')
    or has_function_privilege('anon', 'fm_private.mcp_task_nodes(uuid,uuid)', 'execute')
    then raise exception '接続を確認せずに木を取得できる'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', true);
  insert into public.fm_tasks(title, due_at) values ('資料を仕上げる', now() + interval '2 days') returning id into task;
  insert into public.fm_task_nodes (id, task_id, parent_id, title, is_action, done_criteria, position, phase_key) values
    (goal, task, null, '内容を整える', false, '見出しが揃った', 0, 'outline'),
    (branch, task, goal, '図を用意する', false, '図を載せた', 0, 'plot'),
    (leaf, task, branch, '図を描く', true, null, 8, null),
    (other, task, goal, '見出しを付ける', true, null, 1, null);
  insert into public.fm_task_nodes (task_id, parent_id, title, is_action, position, done_at, archived_at) values
    (task, branch, '元データを選ぶ', true, 1, now(), null),
    (task, goal, '退避した作業', true, 2, null, now());
  plan := jsonb_build_array(jsonb_build_object('task_id', task, 'plan_date', today + 1, 'action_count', 2, 'minutes', 15));
  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  if not exists (select from public.fm_day_assignments where task_id = task and action_count = 2 and minutes = 15)
    then raise exception '行動の個数から分数を作り直した'; end if;

  set local role anon;
  r := public.fm_mcp_schedule(token);
  perform pg_temp.check_schedule_keys(r, today);
  listed := public.fm_mcp_tasks(token);
  if jsonb_array_length(listed) <> 1 or listed#>>'{0,id}' is distinct from task::text
    or jsonb_array_length(listed#>'{0,nodes}') <> 5 or jsonb_array_length(listed#>'{0,steps}') <> 3
    or listed#>>'{0,nodes,1,done_criteria}' is distinct from '図を載せた'
    or listed#>>'{0,nodes,2,done}' is distinct from 'true'
    or listed#>>'{0,nodes,3,parent_id}' is distinct from branch::text
    or listed#>>'{0,nodes,3,id}' is distinct from leaf::text
    or listed#>>'{0,steps,1,title}' is distinct from '図を描く'
    or listed#>>'{0,steps,1,minutes}' is distinct from '25'
    or exists (select from jsonb_array_elements(listed#>'{0,nodes}') n where not n ?& allowed or n - allowed <> '{}')
    or (listed::text || r::text) ~ 'phase|kind|origin|level|axes|ease|reason_key|started_at|archived_at|退避|別の人'
    then raise exception '木で同意の範囲・順序・完了が崩れた'; end if;
  if r#>>'{by_day,0,action_count}' is distinct from '2' or r#>>'{by_day,0,minutes}' is distinct from '15'
    or r#>>'{deadlines,0,remaining_actions}' is distinct from '2' or r#>>'{deadlines,0,remaining_minutes}' is distinct from '50'
    or r#>>'{by_day,0,next_step}' is distinct from '図を描く' or r#>>'{deadlines,0,next_step}' is distinct from '図を描く'
    then raise exception '未完了の行動の数または順序が違う'; end if;
  since := (r->>'server_time')::timestamptz;
  set local role authenticated;
  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  if public.fm_mcp_schedule(token, 7, since)->'by_day' <> '[]' or public.fm_mcp_tasks(token, since) <> '[]'
    then raise exception '同じ割り当てで差分が出た'; end if;
  update public.fm_task_nodes set done_criteria = '図に題名を付けた' where id = branch;
  if public.fm_mcp_tasks(token, since)#>>'{0,nodes,1,done_criteria}' is distinct from '図に題名を付けた'
    then raise exception '完了基準だけの変更を取得できない'; end if;
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  update public.fm_task_nodes set done_at = now() where id = leaf;
  perform public.fm_replace_day_assignments(today, jsonb_set(plan #- '{0,minutes}', '{0,action_count}', '1'), now(), '[]');
  r := public.fm_mcp_schedule(token, 7, since);
  if r#>>'{by_day,0,action_count}' is distinct from '1' or r#>>'{by_day,0,minutes}' is distinct from '25'
    or r#>>'{deadlines,0,remaining_actions}' is distinct from '1'
    or r#>>'{by_day,0,next_step}' is distinct from '見出しを付ける' or r->'removed' <> '[]'
    then raise exception '行動を完了した差分と割り当ての更新が違う'; end if;
  since := (r->>'server_time')::timestamptz;
  update public.fm_task_nodes set done_at = now() where id = other;
  perform public.fm_replace_day_assignments(today, '[]', now(), '[]');
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if r#>>'{deadlines,0,remaining_actions}' is distinct from '0' or r#>>'{deadlines,0,remaining_minutes}' is distinct from '0'
    or r#>'{deadlines,0,next_step}' is distinct from 'null'::jsonb or r->'by_day' <> '[]'
    or r#>>'{removed,0,id}' is distinct from task || ':' || (today + 1) or r#>>'{removed,0,reason}' is distinct from 'rescheduled'
    then raise exception '全行動の完了と日別割り当ての取り消しが違う'; end if;
  delete from public.fm_tasks where id = task;
end
$$;
