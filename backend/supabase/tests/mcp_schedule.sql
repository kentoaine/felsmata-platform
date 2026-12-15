do $$
declare
  token text := pg_temp.h('access-live');
  task uuid := current_setting('test.c_task')::uuid;
  today date := fm_private.group_plan_day(now());
  day_id text := task || ':' || (today + 1);
  tomorrow jsonb := jsonb_build_object('task_id', task, 'plan_date', today + 1, 'minutes', 25);
  plan jsonb := jsonb_build_array(tomorrow);
  since timestamptz;
  stamp timestamptz;
  r jsonb;
begin
  if to_regclass('public.fm_prep_requests') is not null or exists (
    select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'fm_private') and p.proname in (
      'fm_queue_prep_requests', 'fm_mcp_prep_claim', 'fm_mcp_prep_complete', 'fm_mcp_today',
      'fm_mcp_condition', 'prep_sweep', 'fm_prep_links_ok', 'fm_prep_memories_ok'
    )
  ) then raise exception '以前のテーブルまたは関数が残っている'; end if;
  update public.fm_mcp_grants set scope = 'prep' where user_id = auth.uid();
  set local role anon;
  if public.fm_mcp_auth(token) then raise exception '旧同意で接続できた'; end if;
  begin
    perform public.fm_mcp_schedule(token);
    raise exception '旧同意で予定を読めた';
  exception when invalid_authorization_specification then null; end;
  begin
    perform public.fm_mcp_tasks(token);
    raise exception '旧同意でタスクを読めた';
  exception when invalid_authorization_specification then null; end;
  begin
    perform public.fm_mcp_add_task(token, '資料をまとめる');
    raise exception '旧同意で候補を作れた';
  exception when invalid_authorization_specification then null; end;
  begin
    perform public.fm_replace_day_assignments(today, '[]', now(), '[]');
    raise exception 'anon が配分を変えられた';
  exception when insufficient_privilege then null; end;
  begin
    perform count(*) from public.fm_day_assignments;
    raise exception 'anon が配分を読めた';
  exception when insufficient_privilege then null; end;
  reset role;
  update public.fm_mcp_grants set scope = 'schedule' where user_id = auth.uid();
  set local role anon;
  if public.fm_mcp_schedule(token)->'computed_at' <> 'null'::jsonb then raise exception '計画前に計算時刻がある'; end if;
  begin
    perform public.fm_mcp_schedule(token, 15);
    raise exception '期間の上限を超えられた';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.fm_mcp_schedule(pg_temp.h('unknown'));
    raise exception '無効な許可で予定を読めた';
  exception when invalid_authorization_specification then null; end;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000d', true);
  begin
    insert into public.fm_day_assignments(task_id, plan_date, minutes) values (task, today, 25);
    raise exception '別の人のタスクを割り当てられた';
  exception when insufficient_privilege then null; end;
  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  if exists (select from public.fm_day_assignments) then raise exception '他人のタスクをRPCで登録できた'; end if;
  insert into public.fm_tasks(title, planned_at, due_at) values ('別の人の作業', now(), now());
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', true);
  update public.fm_tasks set planned_at = now() + interval '2 days', due_at = now() + interval '3 days' where id = task;
  perform public.fm_replace_day_assignments(today - 1, plan || jsonb_build_object('task_id', task, 'plan_date', today, 'minutes', 10), now(), '[]');
  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  select updated_at into strict stamp from public.fm_day_assignments where plan_date = today + 1;

  set local role anon;
  r := public.fm_mcp_schedule(token);
  if r->>'computed_at' is null or jsonb_array_length(r->'timed') <> 1 or r#>>'{timed,0,id}' <> 'planned:' || task
     or jsonb_array_length(r->'by_day') <> 2 or r#>>'{by_day,0,date}' <> today::text or r#>>'{by_day,1,id}' <> day_id
     or jsonb_array_length(r->'deadlines') <> 1 or r#>>'{deadlines,0,remaining_minutes}' <> '25'
     or r#>>'{deadlines,0,next_step}' <> '先行研究を読む' or r->'removed' <> '[]' then raise exception '朝の予定が違う'; end if;
  if jsonb_array_length(public.fm_mcp_tasks(token)) <> 1 or (r::text || public.fm_mcp_tasks(token)::text)
     ~ 'level|axes|sleep|_band|score|eased|load|memory|memories|step_id|reason|別の人' then raise exception '予定に対象外の情報がある'; end if;
  if public.fm_mcp_schedule(token, 2)->'timed' <> '[]' then raise exception '期間外の約束が出た'; end if;
  if jsonb_array_length(public.fm_mcp_schedule(token, 1)->'by_day') <> 1
    or jsonb_array_length(public.fm_mcp_schedule(token, 14)->'deadlines') <> 1
    then raise exception '取得期間の両端の扱いが違う'; end if;
  since := (r->>'server_time')::timestamptz;
  set local role authenticated;
  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  if stamp is distinct from (select updated_at from public.fm_day_assignments where plan_date = today + 1)
    then raise exception '再計算だけで配分の更新時刻が動いた'; end if;
  r := public.fm_mcp_schedule(token, 7, since);
  if r - 'server_time' - 'computed_at' <> '{"timed":[],"by_day":[],"deadlines":[],"removed":[]}'::jsonb
    or public.fm_mcp_tasks(token, since) <> '[]' then raise exception '同じ計画に差分がある'; end if;
  perform public.fm_replace_day_assignments(today, '[]', now(), '[]');
  r := public.fm_mcp_schedule(token, 7, since);
  if r#>>'{removed,0,id}' is distinct from day_id or r#>>'{removed,0,reason}' <> 'rescheduled'
    or r->'by_day' <> '[]' then raise exception '取り下げの差分が違う'; end if;

  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  perform public.fm_replace_day_assignments(today, jsonb_set(plan, '{0,minutes}', '15'), now(), '[]');
  if not exists (select from public.fm_day_assignments where plan_date = today + 1 and minutes = 15
    and status = 'active' and updated_at > stamp) then raise exception '再登録または分数の変更が反映されなかった'; end if;
  insert into public.fm_day_assignments(task_id, plan_date, minutes, status, updated_at) values
    (task, today - 1, 25, 'active', now()), (task, today + 2, 25, 'dropped', now() - interval '15 days');
  perform public.fm_replace_day_assignments(today, plan, now(), '[]');
  if (select count(*) from public.fm_day_assignments) <> 2 then raise exception '過去の配分か古い取り下げが残った'; end if;
  since := (public.fm_mcp_schedule(token)->>'computed_at')::timestamptz;
  perform public.fm_record_placements(today, now(), '[]');
  if (public.fm_mcp_schedule(token)->>'computed_at')::timestamptz <= since
    or (select count(*) from public.fm_day_assignments) <> 2 then raise exception '当日のみの再計画の扱いが違う'; end if;
  begin
    perform public.fm_replace_day_assignments(today, jsonb_set(plan, '{0,minutes}', '0'), now(), '[]');
    raise exception '分数が不正な計画が通った';
  exception when check_violation then null; end;
  if (select minutes from public.fm_day_assignments where plan_date = today + 1) is distinct from 25
    then raise exception '不正な計画で配分が変わった'; end if;
end
$$;

select set_config('test.schedule_since', public.fm_mcp_schedule(pg_temp.h('access-live'))->>'server_time', false);

do $$
declare
  token text := pg_temp.h('access-live');
  task uuid := current_setting('test.c_task')::uuid;
  today date := fm_private.group_plan_day(now());
  day_id text := task || ':' || (today + 1);
  since timestamptz := current_setting('test.schedule_since')::timestamptz;
  step uuid := (select id from public.fm_task_steps where task_id = task);
  block jsonb := jsonb_build_array(jsonb_build_object('task_id', task, 'step_id', step, 'placed_at', now(), 'load', 'light'));
  placement uuid;
  r jsonb;
begin
  set local role authenticated;
  perform public.fm_replace_day_assignments(today, jsonb_build_array(
    jsonb_build_object('task_id', task, 'plan_date', today + 1, 'minutes', 25)), now(), block);
  r := public.fm_mcp_schedule(token, 7, since);
  select id into strict placement from public.fm_placements where task_id = task;
  if r#>>'{timed,0,id}' is distinct from placement::text
    or (r#>>'{timed,0,end}')::timestamptz - (r#>>'{timed,0,start}')::timestamptz is distinct from interval '25 minutes'
    or r#>>'{timed,0,step}' is distinct from '先行研究を読む' or r->'by_day' <> '[]'
    or r#>>'{removed,0,id}' is distinct from task || ':' || today then raise exception '当日配置への切り替えが違う'; end if;
  since := (r->>'server_time')::timestamptz;
  perform public.fm_record_placements(today, now(), block);
  if public.fm_mcp_schedule(token, 7, since)->'timed' <> '[]' then raise exception '同じ配置が再度出た'; end if;
  perform public.fm_record_placements(today, now(), jsonb_set(block, '{0,placed_at}', to_jsonb(now() + interval '30 minutes')));
  r := public.fm_mcp_schedule(token, 7, since);
  if r#>>'{timed,0,id}' is distinct from placement::text
    or (r#>>'{timed,0,start}')::timestamptz is distinct from now() + interval '30 minutes'
    or r->'removed' <> '[]' or r->'by_day' <> '[]' or r->'deadlines' <> '[]'
    then raise exception '配置の時刻だけの変更で ID または別の予定が変わった'; end if;
  since := (r->>'server_time')::timestamptz;
  update public.fm_task_steps set title = '図を描く', minutes = 15 where id = step;
  if public.fm_mcp_tasks(token, since)#>>'{0,steps,0,title}' is distinct from '図を描く'
    or public.fm_mcp_schedule(token, 7, since)#>>'{deadlines,0,remaining_minutes}' is distinct from '15'
    then raise exception '一歩の変更が伝わらない'; end if;
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  insert into public.fm_task_phases(task_id, phase_key, title, minutes, base_minutes)
    values (task, 'plot', '作図', 15, 15);
  if public.fm_mcp_tasks(token, since)#>>'{0,id}' is distinct from task::text then raise exception '工程の変更が伝わらない'; end if;
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  update public.fm_tasks set planned_at = now() + interval '1 day', due_at = now() + interval '1 month' where id = task;
  r := public.fm_mcp_schedule(token, 7, since);
  if r#>>'{timed,1,id}' is distinct from 'planned:' || task or r->'by_day' <> '[]' or r->'deadlines' <> '[]'
    or not r->'removed' @> jsonb_build_array(jsonb_build_object('id', day_id), jsonb_build_object('id', 'deadline:' || task))
    then raise exception '時刻が決まった配分または範囲外になった締切の扱いが違う'; end if;
  since := (r->>'server_time')::timestamptz;
  update public.fm_tasks set planned_at = null where id = task;
  if not public.fm_mcp_schedule(token, 7, since)->'removed' @> jsonb_build_array(jsonb_build_object('id','planned:' || task))
    then raise exception '約束の取り消しが伝わらない'; end if;
  if public.fm_mcp_schedule(token, 7, since)#>>'{by_day,0,id}' is distinct from day_id
    then raise exception '約束を取り消した後の日付の扱いが違う'; end if;
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  perform public.fm_replace_task_steps(task, '[{"title":"図に色をつける","minutes":10}]', '', 'normal');
  r := public.fm_mcp_schedule(token, 7, since);
  if not r->'removed' @> jsonb_build_array(jsonb_build_object('id', placement, 'reason', 'rescheduled'))
    or r->'timed' <> '[]' or r#>>'{by_day,0,id}' is distinct from day_id
    or public.fm_mcp_tasks(token, since)#>>'{0,steps,0,title}' is distinct from '図に色をつける'
    then raise exception '再分解で旧配置の取り下げか日付の識別子が違う'; end if;
  since := (r->>'server_time')::timestamptz;
  perform public.fm_complete_task(task, '{}');
  r := public.fm_mcp_schedule(token, 7, since);
  if not r->'removed' @> jsonb_build_array(jsonb_build_object('id', day_id, 'reason', 'completed'))
    or r->'deadlines' <> '[]' or r->'timed' <> '[]' then raise exception '完了済みの予定が残った'; end if;
  delete from public.fm_tasks where id = task;
  if exists (select from public.fm_day_assignments) then raise exception '削除したタスクの配分が残った'; end if;
  insert into public.fm_tasks(title, planned_at, due_at) values ('資料を用意する', now(), now()) returning id into task;
  perform public.fm_replace_day_assignments(today, jsonb_build_array(
    jsonb_build_object('task_id', task, 'plan_date', today + 1, 'minutes', 10)), now(), '[]');
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  delete from public.fm_tasks where id = task;
  r := public.fm_mcp_schedule(token, 7, since);
  if not r->'removed' @> jsonb_build_array(jsonb_build_object('id', task || ':' || (today + 1), 'reason', 'rescheduled'),
    jsonb_build_object('id', 'planned:' || task, 'reason', 'rescheduled'),
    jsonb_build_object('id', 'deadline:' || task, 'reason', 'rescheduled')) then raise exception '削除した予定を取り消せない'; end if;
  if public.fm_mcp_schedule(token, 7, (r->>'server_time')::timestamptz)->'removed' <> '[]'
    then raise exception '同じ取り消しが再度出た'; end if;
  set local role anon;
  for i in 1..20 loop
    perform public.fm_mcp_add_task(token, '図を確認する', now());
  end loop;
  if public.fm_mcp_tasks(token) <> '[]' or public.fm_mcp_schedule(token)->'deadlines' <> '[]'
    then raise exception '未承認の候補が予定か一覧に出た'; end if;
  begin
    perform public.fm_mcp_add_task(token, '候補の上限を確認する');
    raise exception '21件目の候補を追加できた';
  exception when program_limit_exceeded then null; end;
end
$$;
