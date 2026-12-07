\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into public.fm_tasks (title) values ('A のタスク');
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
  today := jsonb_build_object('step_id', step.id, 'task_id', step.task_id, 'plan_date', '2026-12-07',
                              'load', 'normal', 'placed_at', '2026-12-07 09:00+09');
  yesterday := today || '{"plan_date":"2026-12-06","placed_at":"2026-12-06 09:00+09"}';
  perform public.fm_record_placements(jsonb_build_array(yesterday, today));
  today := today || '{"load":"heavy","placed_at":"2026-12-07 10:00+09"}';
  perform public.fm_record_placements(jsonb_build_array(today));
  if (select count(*) from public.fm_placements) <> 2 or not exists (
    select 1 from public.fm_placements where plan_date = '2026-12-07' and outcome = 'pending'
      and load = 'heavy' and placed_at = '2026-12-07 10:00+09' and done_at is null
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

  update public.fm_placements set outcome = 'missed' where plan_date = '2026-12-06';
  perform public.fm_record_placements(jsonb_build_array(today || '{"load":"light","placed_at":"2026-12-07 14:00+09"}',
                                                       yesterday || '{"load":"light","placed_at":"2026-12-06 14:00+09"}'));
  if not exists (select 1 from public.fm_placements where plan_date = '2026-12-07' and outcome = 'done'
                   and done_at = finished_at and load = 'heavy' and placed_at = '2026-12-07 10:00+09')
    or not exists (select 1 from public.fm_placements where plan_date = '2026-12-06' and outcome = 'missed'
                   and load = 'normal' and placed_at = '2026-12-06 09:00+09')
    then raise exception '翌日の取り消しか再計画で確定した配置が変わった'; end if;
end
$$;
insert into public.fm_condition_daily (day, score, level) values ('2026-12-07', 62, 'steady');
insert into public.fm_mcp_keys (label, key_hash) values ('test', encode(extensions.digest('key-a', 'sha256'), 'hex'));

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$
begin
  if (select count(*) from public.fm_tasks) <> 0 then raise exception 'B に A のタスクが見えている'; end if;
  if exists (select 1 from public.fm_placements) then raise exception 'B に A の配置が見えている'; end if;
  if (select count(*) from public.fm_mcp_keys) <> 0 then raise exception 'B に A の接続キーが見えている'; end if;
  begin
    insert into public.fm_tasks (user_id, title) values ('00000000-0000-0000-0000-00000000000a', '他人として書く');
    raise exception 'B が A として書けてしまった';
  exception when insufficient_privilege then null;
  end;
  update public.fm_tasks set title = '書き換え';
  if found then raise exception 'B が A のタスクを更新できた'; end if;
end
$$;

do $$
declare
  own_task uuid;
  own_step uuid;
begin
  insert into public.fm_tasks (title) values ('B のタスク') returning id into own_task;
  insert into public.fm_task_steps (task_id, title) values (own_task, 'B のステップ') returning id into own_step;
  begin
    insert into public.fm_placements (user_id, task_id, step_id, plan_date, load, placed_at)
      values ('00000000-0000-0000-0000-00000000000a', own_task, own_step, '2026-12-07', 'light', now());
    raise exception 'B が A として配置を書けた';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
      values (current_setting('test.placement_task_id')::uuid, current_setting('test.placement_step_id')::uuid,
              '2026-12-07', 'light', now());
    raise exception 'B が A のステップに配置を書けた';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.fm_set_step_done(current_setting('test.placement_step_id')::uuid, now(), '2026-12-07'))
    then raise exception 'B が A のステップを完了にできた'; end if;
end
$$;

reset role;
set role anon;
do $$
declare
  v jsonb;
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
  v := public.fm_mcp_tasks('key-a');
  if jsonb_array_length(v) <> 1 or v -> 0 -> 'steps' -> 0 ->> 'minutes' <> '25' then raise exception 'MCP のタスクが違う: %', v; end if;
  if public.fm_mcp_condition('key-a') ->> 'level' <> 'steady' then raise exception 'MCP の段階が違う'; end if;
  if public.fm_mcp_condition('key-a') ? 'score' then raise exception 'MCP にスコアの数値が出ている'; end if;
  begin
    perform public.fm_mcp_tasks('wrong');
    raise exception '間違ったキーが通った';
  exception when invalid_authorization_specification then null;
  end;
  perform public.fm_mcp_add_task('key-a', '外部 AI から');
end
$$;
reset role;
do $$
begin
  if exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name = 'fm_placements'
      and column_name not in ('id', 'user_id', 'plan_date', 'task_id', 'step_id', 'load', 'placed_at', 'outcome', 'done_at', 'created_at')
  ) then raise exception '配置に行動記録以外の列がある'; end if;
  if (select count(*) from public.fm_tasks where status = 'inbox' and source = 'mcp') <> 1 then raise exception 'MCP の追加が Inbox に入っていない'; end if;
end
$$;
select 'rls ok' as result;
