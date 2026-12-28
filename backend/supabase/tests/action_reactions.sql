begin;
insert into auth.users values (md5('react-owner')::uuid), (md5('react-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('react-owner')::uuid::text, true);

do $$
declare
  t uuid;
  a uuid;
  other_task uuid;
  session_id uuid;
  manual_task uuid;
  stamp timestamptz := now() - interval '5 minutes';
  event uuid := md5('reaction')::uuid;
begin
  insert into public.fm_tasks (title, load) values ('原稿', 'heavy') returning id into t;
  insert into public.fm_tasks (title) values ('別件') returning id into other_task;
  insert into public.fm_task_steps (task_id, title, position) values (t, '本文', 0) returning id into a;
  if public.fm_record_action_reaction(event, a, other_task, 'started', null, 10, stamp)
    or public.fm_record_action_reaction(event, t, t, 'started', null, 10, stamp)
    then raise exception '別の行動に返事が付いた'; end if;
  perform public.fm_record_placements(current_date, stamp, jsonb_build_array(jsonb_build_object(
    'task_id', t, 'step_id', a, 'placed_at', stamp, 'load', 'heavy', 'place_kind', 'work')));
  if exists (select from public.fm_action_history) then raise exception '計画だけで学習した'; end if;
  if not public.fm_record_action_reaction(event, a, t, 'not_now', 'wrong_place', 10, stamp)
    or not public.fm_record_action_reaction(event, a, t, 'started', null, 25, stamp)
    then raise exception '返事の受理と再送'; end if;
  if (select count(*) from public.fm_action_reactions) <> 1 or not exists (
      select from public.fm_action_history where action_id = a and task_id = t and kind = 'not_now'
        and reason = 'wrong_place' and load = 'heavy' and place_kind = 'work' and at = stamp and active_seconds is null)
    then raise exception '最初の返事を1回だけ読む'; end if;
  if not public.fm_record_action_reaction(gen_random_uuid(), other_task, other_task, 'lighter', 'not_feeling', 5, stamp)
    then raise exception '未分解の行動への返事'; end if;
  begin
    perform public.fm_record_action_reaction(gen_random_uuid(), a, t, 'tired', null, 5, stamp);
    raise exception '疲れの登録を許可した';
  exception when check_violation then null;
  end;
  insert into public.fm_focus_sessions(task_id, step_id, planned_minutes, started_at, ended_at, paused_seconds, completed, end_reason)
    values (t, a, 15, now() - interval '35 minutes', now() - interval '20 minutes', 60, true, 'timer_done') returning id into session_id;
  perform public.fm_set_focus_place(session_id, 'home', null);
  if exists (select from public.fm_action_history where kind = 'completed' and action_id = a)
    or exists (select from public.fm_task_nodes where id = a and done_at is not null)
    then raise exception 'タイマーが終わっただけで完了した'; end if;
  if not exists (select from public.fm_action_history where kind = 'started' and action_id = a
      and load = 'heavy' and active_seconds = 840 and place_kind = 'home')
    then raise exception '休憩を除いた集中と場所の種類がない'; end if;
  insert into public.fm_focus_sessions(task_id, step_id, planned_minutes, started_at, completed)
    values (t, a, 15, now() - interval '2 minutes', false);
  if not exists (select from public.fm_action_history where kind = 'started' and action_id = a and active_seconds = 0)
    then raise exception '開始の返事と未終了の集中を区別できない'; end if;
  if not exists (select from public.fm_action_history where task_id = t and undated and active_seconds > 0)
    then raise exception '期限なしの作業時間が分からない'; end if;
  manual_task := public.fm_create_open_task('{"title":"目を通す","source":"manual"}');
  update public.fm_task_nodes set done_at = stamp where task_id = manual_task and is_action;
  if not exists (select from public.fm_action_history where task_id = manual_task and kind = 'completed'
      and undated and active_seconds is null and at = stamp and place_kind is null)
    then raise exception 'タイマーなしの完了を判断できない'; end if;
  update public.fm_tasks set due_at = now() + interval '1 day' where id = t;
  if exists (select from public.fm_action_history where task_id = t and undated)
    then raise exception '期限を設定した行動を期限なしに数えた'; end if;
  if has_table_privilege('anon', 'public.fm_action_reactions', 'select')
      or has_table_privilege('authenticated', 'public.fm_action_reactions', 'update')
      or has_table_privilege('authenticated', 'public.fm_action_reactions', 'delete')
      or has_function_privilege('authenticated', 'public.fm_expire_action_reactions()', 'execute')
      or has_function_privilege('anon', 'public.fm_record_action_reaction(uuid,uuid,uuid,text,text,integer,timestamptz)', 'execute')
      then raise exception '権限が広すぎる'; end if;
  perform set_config('request.jwt.claim.sub', md5('react-other')::uuid::text, true);
  if exists (select from public.fm_action_reactions) or exists (select from public.fm_action_history)
    or public.fm_record_action_reaction(event, a, t, 'started', null, 10, stamp)
    then raise exception '他人の反応を読み書きできる'; end if;
  perform set_config('request.jwt.claim.sub', md5('react-owner')::uuid::text, true);
end $$;
reset role;
update public.fm_action_reactions set at = now() - interval '90 days' where kind = 'lighter';
set local role authenticated;
do $$ begin
  if (select count(*) from public.fm_action_reactions) <> 1 then raise exception '期限切れの反応が読み取れる'; end if;
end $$;
set local role service_role;
select public.fm_expire_action_reactions();
reset role;
do $$ begin
  if (select count(*) from public.fm_action_reactions) <> 1 or exists (select from public.fm_action_reactions where kind = 'lighter')
    then raise exception '90日で消えていない'; end if;
end $$;
rollback;
