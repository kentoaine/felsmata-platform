create function pg_temp.check_schedule_keys(payload jsonb, today date) returns void language plpgsql as $$
declare
  root_keys text[] := array['server_time', 'plan_date', 'computed_at', 'timed', 'by_day', 'deadlines', 'preparations', 'removed'];
  common_keys text[] := array['id', 'task_id', 'updated_at'];
  work_keys text[] := common_keys || array['title', 'goal', 'due_at'];
  bucket text;
  allowed text[];
begin
  if not payload ?& root_keys or payload - root_keys <> '{}'
     or payload->>'plan_date' is distinct from today::text
    then raise exception '計画日または予定の返却項目が違う'; end if;
  for bucket, allowed in values
    ('timed', work_keys || array['start', 'end', 'step']),
    ('by_day', work_keys || array['date', 'action_count', 'minutes', 'next_step']),
    ('deadlines', work_keys || array['remaining_actions', 'remaining_minutes', 'next_step', 'start_by', 'outlook', 'today_minutes', 'shortage_minutes', 'estimated']),
    ('preparations', array['task_id', 'action_id', 'title', 'step', 'start']),
    ('removed', common_keys || array['reason'])
  loop
    if jsonb_typeof(payload->bucket) is distinct from 'array' or exists (
      select from jsonb_array_elements(payload->bucket) item
      where not item ?& allowed or item - allowed <> '{}'
    ) then raise exception '% の返却項目が違う', bucket; end if;
  end loop;
end
$$;

do $$
declare
  token text := pg_temp.h('access-live');
  connected uuid := (select grant_id from fm_private.mcp_tokens where token_hash = token);
  other uuid;
  read_at timestamptz;
  r jsonb;
begin
  insert into public.fm_mcp_grants (user_id, client_id, client_name, redirect_host, scope)
    values (auth.uid(), 'other', '別の接続', 'other.example', 'schedule') returning id into other;
  set local role anon;
  if not public.fm_mcp_auth(token) then raise exception '接続を確認できない'; end if;
  perform public.fm_mcp_tasks(token);
  begin
    perform public.fm_mcp_schedule(token, 0);
    raise exception '無効な日数で予定を読めた';
  exception when invalid_parameter_value then null; end;
  set local role authenticated;
  if exists (select from public.fm_mcp_grants where last_schedule_read_at is not null)
    then raise exception '認証・タスク一覧・取得失敗で予定の読取時刻が付いた'; end if;
  begin
    update public.fm_mcp_grants set last_schedule_read_at = now() where id = connected;
    raise exception '本人が予定の読取時刻を書き換えられた';
  exception when insufficient_privilege then null; end;
  set local role anon;
  r := public.fm_mcp_schedule(token);
  read_at := (r->>'server_time')::timestamptz;
  perform public.fm_mcp_auth(token);
  perform public.fm_mcp_tasks(token);
  set local role authenticated;
  if read_at is null or (select last_schedule_read_at from public.fm_mcp_grants where id = connected) is distinct from read_at
    then raise exception '予定の取得後に認証・タスク一覧で読取時刻が変わった'; end if;
  r := public.fm_mcp_schedule(token, 7, read_at);
  if (r->>'server_time')::timestamptz <= read_at or not exists (
    select from public.fm_mcp_grants where id = connected and last_schedule_read_at = (r->>'server_time')::timestamptz
  ) then raise exception '空の差分の取得で予定の読取時刻が進まない'; end if;
  if exists (select from public.fm_mcp_grants where id = other and last_schedule_read_at is not null)
    then raise exception '別の接続の予定の読取時刻が変わった'; end if;
  reset role;
  delete from public.fm_mcp_grants where id = other;
end
$$;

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
  perform pg_temp.check_schedule_keys(r, today);
  if (r#>>'{timed,0,due_at}')::timestamptz is distinct from now() + interval '3 days'
    or (r#>>'{by_day,0,due_at}')::timestamptz is distinct from now() + interval '3 days'
    or r#>>'{by_day,0,action_count}' is distinct from '1' or r#>>'{by_day,0,minutes}' is distinct from '10'
    or r#>>'{by_day,1,next_step}' is distinct from '先行研究を読む'
    then raise exception '時刻・日付ごとの締切または一歩が違う'; end if;
  if r->>'computed_at' is null or jsonb_array_length(r->'timed') <> 1 or r#>>'{timed,0,id}' <> 'planned:' || task
     or jsonb_array_length(r->'by_day') <> 2 or r#>>'{by_day,0,date}' <> today::text or r#>>'{by_day,1,id}' <> day_id
     or jsonb_array_length(r->'deadlines') <> 1 or r#>>'{deadlines,0,remaining_minutes}' <> '25'
     or r#>>'{deadlines,0,next_step}' <> '先行研究を読む' or r->'removed' <> '[]' then raise exception '朝の予定が違う'; end if;
  if jsonb_array_length(public.fm_mcp_tasks(token)) <> 1 or (r::text || public.fm_mcp_tasks(token)::text)
     ~ 'level|axes|sleep|_band|score|eased|load|memory|memories|step_id|reason|別の人|ready_by|wake_minutes|category|external_id|kind|phase'
     then raise exception '予定に対象外の情報がある'; end if;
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
  perform pg_temp.check_schedule_keys(r, today);
  if r - 'server_time' - 'computed_at' - 'plan_date' <> '{"timed":[],"by_day":[],"deadlines":[],"preparations":[],"removed":[]}'::jsonb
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
  perform pg_temp.check_schedule_keys(r, today);
  if r#>>'{timed,0,id}' is distinct from placement::text
    or (r#>>'{timed,0,due_at}')::timestamptz is distinct from (select due_at from public.fm_tasks where id = task)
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
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if public.fm_mcp_tasks(token, since)#>>'{0,steps,0,title}' is distinct from '図を描く'
    or r#>>'{deadlines,0,remaining_actions}' is distinct from '1'
    or r#>>'{deadlines,0,remaining_minutes}' is distinct from '25'
    or (r#>>'{timed,0,end}')::timestamptz - (r#>>'{timed,0,start}')::timestamptz is distinct from interval '25 minutes'
    or r#>>'{by_day,0,next_step}' is distinct from '図を描く'
    then raise exception '一歩の変更が伝わらない'; end if;
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  insert into public.fm_task_phases(task_id, phase_key, title, minutes, base_minutes)
    values (task, 'plot', '作図', 15, 15);
  if public.fm_mcp_tasks(token, since)#>>'{0,id}' is distinct from task::text then raise exception '工程の変更が伝わらない'; end if;
  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  update public.fm_tasks set planned_at = now() + interval '1 day', due_at = now() + interval '1 month' where id = task;
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if r#>>'{timed,1,id}' is distinct from 'planned:' || task or r->'by_day' <> '[]' or r->'deadlines' <> '[]'
    or (r#>>'{timed,1,due_at}')::timestamptz is distinct from now() + interval '1 month'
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
  perform pg_temp.check_schedule_keys(r, today);
  if not r->'removed' @> jsonb_build_array(jsonb_build_object('id', placement, 'reason', 'rescheduled'))
    or r->'timed' <> '[]' or r#>>'{by_day,0,id}' is distinct from day_id
    or r#>>'{by_day,0,next_step}' is distinct from '図に色をつける'
    or (r#>>'{by_day,0,due_at}')::timestamptz is distinct from now() + interval '1 month'
    or public.fm_mcp_tasks(token, since)#>>'{0,steps,0,title}' is distinct from '図に色をつける'
    then raise exception '再分解で旧配置の取り下げか日付の識別子が違う'; end if;
  since := (r->>'server_time')::timestamptz;
  perform public.fm_complete_task(task, '{}');
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if not r->'removed' @> jsonb_build_array(jsonb_build_object('id', day_id, 'reason', 'completed'))
    or r->'by_day' <> '[]' or r->'deadlines' <> '[]' or r->'timed' <> '[]' then raise exception '完了済みの予定が残った'; end if;
  delete from public.fm_tasks where id = task;
  if exists (select from public.fm_day_assignments) then raise exception '削除したタスクの配分が残った'; end if;
  insert into public.fm_tasks(title, planned_at) values ('資料を用意する', now()) returning id into task;
  perform public.fm_replace_day_assignments(today, jsonb_build_array(
    jsonb_build_object('task_id', task, 'plan_date', today + 1, 'minutes', 10)), now(), '[]');
  r := public.fm_mcp_schedule(token);
  perform pg_temp.check_schedule_keys(r, today);
  if r#>'{timed,0,due_at}' is distinct from 'null'::jsonb
    or r#>'{by_day,0,due_at}' is distinct from 'null'::jsonb
    or r#>'{by_day,0,next_step}' is distinct from 'null'::jsonb
    then raise exception '締切や一歩のない予定で null が返らない'; end if;
  since := (r->>'server_time')::timestamptz;
  insert into public.fm_task_steps(task_id, position, title, done_at) values
    (task, 2, '要点をまとめる', null), (task, 0, '資料を選ぶ', now()), (task, 1, '資料を読む', null);
  update public.fm_tasks set due_at = now() where id = task;
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if r#>>'{deadlines,0,remaining_actions}' is distinct from '2'
    or r#>>'{deadlines,0,remaining_minutes}' is distinct from '50'
    or r#>>'{by_day,0,next_step}' is distinct from '資料を読む'
    or (r#>>'{by_day,0,due_at}')::timestamptz is distinct from now()
    or (r#>>'{timed,0,due_at}')::timestamptz is distinct from now()
    then raise exception '差分に未完了の先頭の一歩・締切の追加が反映されない'; end if;
  since := (r->>'server_time')::timestamptz;
  update public.fm_task_nodes set progress_percent = 50 where task_id = task and title = '資料を読む';
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if r#>>'{deadlines,0,remaining_actions}' is distinct from '2'
    or r#>>'{deadlines,0,remaining_minutes}' is distinct from '38'
    or r::text like '%progress_percent%'
    then raise exception '行動の途中でも残り分数だけを減らし共有範囲を維持する'; end if;
  since := (r->>'server_time')::timestamptz;
  update public.fm_task_steps set done_at = now() where task_id = task and position = 1;
  r := public.fm_mcp_schedule(token, 7, since);
  if r#>>'{deadlines,0,remaining_actions}' is distinct from '1'
    or r#>>'{deadlines,0,remaining_minutes}' is distinct from '25'
    or r#>>'{by_day,0,next_step}' is distinct from '要点をまとめる'
    then raise exception '一歩の完了後に次の一歩が伝わらない'; end if;
  since := (r->>'server_time')::timestamptz;
  delete from public.fm_tasks where id = task;
  r := public.fm_mcp_schedule(token, 7, since);
  perform pg_temp.check_schedule_keys(r, today);
  if r->'timed' <> '[]' or r->'by_day' <> '[]' or r->'deadlines' <> '[]'
    or not r->'removed' @> jsonb_build_array(jsonb_build_object('id', task || ':' || (today + 1), 'reason', 'rescheduled'),
    jsonb_build_object('id', 'planned:' || task, 'reason', 'rescheduled'),
    jsonb_build_object('id', 'deadline:' || task, 'reason', 'rescheduled')) then raise exception '削除した予定を取り消せない'; end if;
  if public.fm_mcp_schedule(token, 7, (r->>'server_time')::timestamptz)->'removed' <> '[]'
    then raise exception '同じ取り消しが再度出た'; end if;
  -- 本人による削除の遅延制約は、MCP の anon に切り替える前に本人の権限で検査する。
  set constraints fm_require_remaining_action immediate;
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
