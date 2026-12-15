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
  update public.fm_mcp_grants set scope = 'prep' where user_id = auth.uid();
  set local role anon;
  if public.fm_mcp_auth(token) then raise exception '旧同意で接続できた'; end if;
  begin
    perform public.fm_mcp_schedule(token);
    raise exception '旧同意で予定を読めた';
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
