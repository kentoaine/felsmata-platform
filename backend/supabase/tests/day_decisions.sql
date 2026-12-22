\set ON_ERROR_STOP on
begin;
insert into auth.users values (md5('day-owner')::uuid), (md5('day-other')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope) values
  (md5('day-grant')::uuid, md5('day-owner')::uuid, 'day-client', '下準備', 'agent.example.invalid', 'schedule context'),
  (md5('day-legacy')::uuid, md5('day-owner')::uuid, 'day-client-2', '閲覧', 'agent.example.invalid', 'schedule');
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
  select md5(k), md5(k)::uuid, 'access', now() + interval '1 hour' from unnest(array['day-grant','day-legacy']) k;

do $$
declare
  token text := md5('day-grant');
  today date := fm_private.group_plan_day(now());
  task uuid := gen_random_uuid();
  action uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  at_time timestamptz := now() + interval '5 minutes';
  pieces jsonb;
  assignments jsonb;
  outlooks jsonb;
  r jsonb;
  cursor_time timestamptz;
  next_at timestamptz := (today + 1 + time '04:00') at time zone 'Asia/Tokyo';
begin
  if has_function_privilege('anon', 'public.fm_record_day_decision(date,timestamptz,jsonb,jsonb,jsonb)', 'execute')
    or has_table_privilege('anon', 'public.fm_day_outlooks','select') then raise exception '匿名で計画を変更または参照できた'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', md5('day-owner')::uuid::text, true);
  insert into public.fm_tasks(id, title, due_at) values (task, '図を作る', now() + interval '2 days');
  insert into public.fm_task_nodes (id, task_id, title, is_action, position, minutes, minutes_source, ai_assist) values
    (action, task, '図を描く', true, 0, 45, 'llm', 'prep'),
    (other, task, '確認する', true, 1, 5, 'stated', 'none');
  pieces := jsonb_build_array(
    jsonb_build_object('task_id', task, 'step_id', action, 'placed_at', at_time, 'load', 'heavy',
      'part_index', 1, 'planned_minutes', 15, 'agreed', true, 'place_kind', 'other', 'place_name', '架空の拠点'),
    jsonb_build_object('task_id', task, 'step_id', action, 'placed_at', at_time + interval '70 minutes', 'load', 'heavy',
      'part_index', 2, 'planned_minutes', 25, 'agreed', false),
    jsonb_build_object('task_id', task, 'step_id', other, 'placed_at', at_time + interval '2 hours', 'load', 'light',
      'part_index', 1, 'planned_minutes', 5, 'agreed', false));
  assignments := jsonb_build_array(jsonb_build_object('task_id', task, 'plan_date', today + 1, 'action_count', 0, 'minutes', 15));
  outlooks := jsonb_build_array(jsonb_build_object('task_id', task, 'remaining_actions', 2, 'remaining_minutes', 60,
    'outlook', 'short', 'estimated', false, 'shortage_minutes', 12, 'today_minutes', 45));
  perform public.fm_record_day_decision(today, now(), pieces, assignments, outlooks);
  if (select count(*) from public.fm_placements where task_id = task) <> 3
    or (select count(*) from public.fm_placements where agreed) <> 1
    or exists (select from public.fm_placements where place_name is not null)
    then raise exception '分割・合意・場所の扱いが違う'; end if;

  set local role anon;
  r := public.fm_mcp_schedule(token);
  if jsonb_array_length(r->'timed') <> 3
    or (r#>>'{timed,0,end}')::timestamptz is distinct from at_time + interval '15 minutes'
    or (r#>>'{timed,2,end}')::timestamptz is distinct from at_time + interval '125 minutes'
    or (r#>'{by_day,0}' @> '{"action_count":0,"minutes":15}') is distinct from true
    or (r#>'{deadlines,0}' @> '{"remaining_actions":2,"remaining_minutes":60,"outlook":"short","shortage_minutes":12,"today_minutes":45,"estimated":false}') is distinct from true
    or r::text ~ '架空の拠点|place_kind|place_name|agreed|load|rest|tired'
    then raise exception '計画どおりの分数・見通しを読めなかった'; end if;
  if jsonb_array_length(r->'preparations') is distinct from 1 or r#>>'{preparations,0,task_id}' is distinct from task::text
    or r#>>'{preparations,0,action_id}' is distinct from action::text
    or (r#>>'{preparations,0,start}')::timestamptz is distinct from at_time
    or public.fm_mcp_schedule(md5('day-legacy'))->'preparations' is distinct from '[]'::jsonb
    then raise exception '下準備の対象・重複・許可範囲が違う'; end if;
  cursor_time := (r->>'server_time')::timestamptz;
  set local role authenticated;
  perform public.fm_record_day_decision(today, now(), pieces, assignments, outlooks);
  r := public.fm_mcp_schedule(token, 7, cursor_time);
  if r->'timed' <> '[]' or r->'by_day' <> '[]' or r->'deadlines' <> '[]' or r->'removed' <> '[]'
    then raise exception '再送で差分が出た'; end if;
  if public.fm_mcp_attach_preparation(token, (r#>>'{preparations,0,task_id}')::uuid, (r#>>'{preparations,0,action_id}')::uuid,
      '図の出典', array['https://lab.example.invalid/source'])->>'status' is distinct from 'saved'
    or public.fm_mcp_schedule(token)->'preparations' is distinct from '[]'::jsonb
    then raise exception '下準備を付けても候補に残った'; end if;

  perform public.fm_record_day_decision(today, now(), pieces - 1, null, jsonb_set(outlooks, '{0,shortage_minutes}', '7'));
  r := public.fm_mcp_schedule(token, 7, cursor_time);
  if jsonb_array_length(r->'removed') <> 1 or r#>>'{deadlines,0,shortage_minutes}' is distinct from '7'
    or jsonb_array_length(public.fm_mcp_schedule(token)->'by_day') <> 1
    then raise exception '一片の取り下げ、見通しの変化または未来の計画の保持が違う'; end if;
  update public.fm_task_nodes set ai_assist = 'prep' where id = other;
  assignments := jsonb_build_array(jsonb_build_object('task_id', task, 'plan_date', today + 1, 'action_count', 1, 'minutes', 5,
    'actions', jsonb_build_array(jsonb_build_object('action_id', other, 'starts_at', next_at))));
  perform public.fm_record_day_decision(today, now(), pieces - 2, assignments, outlooks);
  r := public.fm_mcp_schedule(token);
  if r#>>'{by_day,0,next_step}' is distinct from '確認する'
      or r#>>'{preparations,0,action_id}' is distinct from other::text
      or (r#>>'{preparations,0,start}')::timestamptz is distinct from next_at
      or public.fm_mcp_schedule(token, 1)->'preparations' is distinct from '[]'::jsonb
    then raise exception '翌日の最初の行動や準備を今日の先頭から選び直した'; end if;
  perform public.fm_record_day_decision(today, now(), pieces - 2,
    jsonb_set(assignments, '{0,actions,0,starts_at}', to_jsonb(now() + interval '24 hours')), outlooks);
  if public.fm_mcp_schedule(token)->'preparations' is distinct from '[]'::jsonb
    then raise exception '24時間以上先の準備を返した'; end if;
  perform public.fm_record_day_decision(today, at_time + interval '30 minutes',
    jsonb_build_array(jsonb_build_object('task_id', task, 'step_id', action, 'load', 'heavy',
      'placed_at', at_time + interval '40 minutes', 'agreed', false, 'planned_minutes', 10)), null, outlooks);
  if not exists (select from public.fm_placements where step_id = action and agreed and placed_at = at_time and outcome = 'pending')
    or not exists (select from public.fm_placements where step_id = action and not agreed
      and placed_at = at_time + interval '40 minutes' and planned_minutes = 10 and outcome = 'pending')
    then raise exception '後から作った案で過ぎた約束が消えた'; end if;
  update public.fm_task_nodes set done_at = now() where id = action;
  r := public.fm_mcp_schedule(token);
  if r#>>'{deadlines,0,remaining_minutes}' is distinct from '5' or r#>>'{deadlines,0,outlook}' is distinct from 'unknown'
    then raise exception '行動の完了後も古い見通しを返した'; end if;
  perform set_config('request.jwt.claim.sub', md5('day-other')::uuid::text, true);
  perform public.fm_record_day_decision(today, now(), pieces, assignments, outlooks);
  if exists (select from public.fm_day_outlooks) or exists (select from public.fm_day_assignments)
    or exists (select from public.fm_placements) then raise exception '他人の計画を操作できた'; end if;
  perform set_config('request.jwt.claim.sub', md5('day-owner')::uuid::text, true);
  if (select count(*) from public.fm_day_outlooks) <> 1 then raise exception '別の人が見通しを消した'; end if;
end
$$;
rollback;
