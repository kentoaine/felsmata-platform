begin;
insert into auth.users values (md5('actuals-owner')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('actuals-owner')::uuid::text, true);

do $$
declare
  task uuid;
  other_task uuid;
  timed uuid;
  untimed uuid;
  edited uuid;
  added uuid;
  retired uuid;
  goal uuid;
  subgoal uuid;
  old_goal uuid;
  started timestamptz := now() - interval '6 hours';
  interrupted timestamptz := now() - interval '2 hours';
  sample record;
  tree jsonb := '[
    {"key":"goal","is_action":false,"phase_key":"outline","title":"構成","done_criteria":"要点が揃う"},
    {"key":"sub","parent_key":"goal","is_action":false,"title":"並び","done_criteria":"順序が決まる"},
    {"key":"a","parent_key":"sub","is_action":true,"title":"測った"},
    {"key":"b","parent_key":"sub","is_action":true,"title":"手動完了"},
    {"key":"c","is_action":true,"title":"直す前"},
    {"key":"old","is_action":false,"phase_key":"build","title":"前の構成","done_criteria":"揃う"},
    {"key":"d","parent_key":"old","is_action":true,"title":"中断"},
    {"key":"e","parent_key":"old","is_action":true,"title":"未着手"}
  ]';
  replacement jsonb := '[{"key":"added","title":"やり直し","is_action":true}]';
begin
  insert into public.fm_tasks (title, kind) values ('見積もりなし', 'slides') returning id into task;
  perform public.fm_replace_task_tree(task, tree);
  select id into strict goal from public.fm_task_nodes where title = '構成';
  select id into strict subgoal from public.fm_task_nodes where title = '並び';
  select id into strict old_goal from public.fm_task_nodes where title = '前の構成';
  select id into strict timed from public.fm_task_nodes where title = '測った';
  select id into strict untimed from public.fm_task_nodes where title = '手動完了';
  select id into strict edited from public.fm_task_nodes where title = '直す前';
  select id into strict retired from public.fm_task_nodes where title = '中断';

  perform public.fm_upsert_focus_session(task, timed, 25, started, null, false);
  perform public.fm_upsert_focus_session(task, timed, 25, started, started + interval '31 minutes 0.9 seconds', true, 60);
  perform public.fm_upsert_focus_session(task, timed, 25, started, null, false);
  perform public.fm_upsert_focus_session(task, timed, 25, started + interval '1 hour',
    started + interval '1 hour 2 minutes 7 seconds', false, 7);
  insert into public.fm_focus_sessions (task_id, node_id, planned_minutes, started_at, ended_at, end_reason)
    values (task, timed, 25, started + interval '2 hours', started + interval '2 hours 25 minutes', 'timer_done');
  if exists (select from public.fm_task_nodes where id = timed and done_at is not null)
    then raise exception '時間切れで行動を自動完了した'; end if;
  perform public.fm_upsert_focus_session(task, retired, 25, interrupted, null, false);
  if not exists (select from public.fm_focus_sessions where node_id = timed and task_kind = 'slides'
      and phase_key = 'outline' and goal_ids = array[goal, subgoal] and end_reason = 'completed')
    or not exists (select from public.fm_task_nodes where id = timed and started_at = started)
    then raise exception '旧版の開始・再送で種類・工程・初回時刻が残らない'; end if;
  perform public.fm_set_node_done(timed, started + interval '3 hours', current_date);
  perform public.fm_set_step_done(untimed, now(), current_date);
  if (select count(*) from public.fm_task_nodes where id in (goal, subgoal) and done_at = now()) <> 2
    then raise exception '全子孫の完了がゴールまで届かない'; end if;
  if not exists (select from public.fm_task_time_actuals(task)
      where scope = 'goal' and node_id = goal and actual_seconds = 3420 and session_count = 3
        and timed_action_count = 1 and total_action_count = 2)
    then raise exception '予定分の頭打ち・休止・途中中断・未計測の扱いが違う'; end if;

  update public.fm_task_nodes set title = '本人が編集' where id = edited;
  insert into public.fm_task_nodes (task_id, title, is_action) values (task, '本人が追加', true) returning id into added;
  update public.fm_tasks set kind = 'report' where id = task;
  update public.fm_task_nodes set phase_key = 'revised' where id = goal;
  if public.fm_replace_task_tree(task, replacement, '{}') is distinct from '{"conflict":true}'::jsonb
    or public.fm_replace_task_tree(task, replacement, null, started) is distinct from '{"conflict":true}'::jsonb
    then raise exception '古い完了一覧・更新時刻で入れ替えられた'; end if;
  replacement := jsonb_set(replacement, '{0,parent_id}', to_jsonb(subgoal));
  if public.fm_replace_task_tree(task, replacement, array[untimed,timed]) is distinct from '{"nodes":1,"actions":1}'::jsonb
    then raise exception '保護したゴールに新しい行動を足せない'; end if;
  if (select count(*) from public.fm_task_nodes where id in (goal, subgoal, timed, untimed, edited, added)
        and archived_at is null) <> 6
    or (select count(*) from public.fm_task_nodes where id in (edited, added) and origin = 'user') <> 2
    or exists (select from public.fm_task_nodes where id in (goal, subgoal) and done_at is not null)
    or (select count(*) from public.fm_task_nodes where id in (old_goal, retired) and archived_at is not null) <> 2
    or exists (select from public.fm_task_nodes where title = '未着手')
    or exists (select from public.fm_task_steps where id = retired or minutes <> 25)
    or exists (select from public.fm_set_node_done(retired, now(), current_date))
    or (select count(*) from public.fm_task_steps) <> 5
    then raise exception '再分解の保持・退避・破棄の対象が違う'; end if;
  if exists (
    select from (select * from public.fm_task_nodes where is_action and archived_at is null) n
    full join public.fm_task_steps s using (id)
    where (s.title, s.done_at, s.task_id) is distinct from (n.title, n.done_at, n.task_id)
  ) then raise exception '再分解後の本人の行動・完了・UUID が旧版と一致しない'; end if;

  -- 集中中に再分解されても、開始時の ID で送る旧版の終了と再送を 1 件にまとめる。
  perform public.fm_upsert_focus_session(task, retired, 25, interrupted, interrupted + interval '11 minutes', false, 60);
  perform public.fm_upsert_focus_session(task, retired, 25, interrupted, null, false);
  if not exists (select from public.fm_focus_sessions where node_id = retired and step_id is null
    and task_kind = 'slides' and phase_key = 'build' and goal_ids = array[old_goal] and end_reason = 'stopped')
    or exists (select from public.fm_upsert_focus_session(task, retired, 25, now(), null, false))
    then raise exception '退避後の終了・再送または別セッションの扱いが違う'; end if;
  perform public.fm_replace_task_tree(task, replacement);
  select * into strict sample from public.fm_task_time_actuals(task) where scope = 'task';
  if (sample.actual_seconds, sample.session_count, sample.timed_action_count, sample.total_action_count,
      sample.timed_completed_action_count, sample.completed_action_count)
      is distinct from (4020::bigint, 4::bigint, 2::bigint, 6::bigint, 1::bigint, 2::bigint)
    then raise exception '退避後の合計または計測した行動数が違う'; end if;
  if not exists (select from public.fm_task_time_actuals(task) where scope = 'action' and node_id = retired and actual_seconds = 600)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'goal' and node_id = old_goal and actual_seconds = 600)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'action' and node_id = untimed
        and actual_seconds = 0 and session_count = 0 and timed_action_count = 0 and total_action_count = 1)
    or not exists (select from public.fm_task_time_actuals(task, 'slides')
        where scope = 'phase' and phase_key = 'outline' and actual_seconds = 3420)
    then raise exception '行動・工程・旧ゴール別の集計が違う'; end if;

  insert into public.fm_tasks (title, kind) values ('一歩も見積もりもなし', 'slides') returning id into other_task;
  perform public.fm_upsert_focus_session(other_task, null, 25, started + interval '4 hours 30 minutes',
    started + interval '4 hours 30 minutes 45 seconds', false);
  perform public.fm_upsert_focus_session(other_task, null, 25, now(), null, false);
  if not exists (select from public.fm_task_time_actuals(other_task)
      where scope = 'task' and actual_seconds = 45 and session_count = 1 and total_action_count = 0)
    or not exists (select from public.fm_task_time_actuals(null, 'slides')
      where scope = 'kind' and task_kind = 'slides' and actual_seconds = 4065 and session_count = 5)
    then raise exception '見積もりなしの実績・種類ごとの合計または未終了の除外が違う'; end if;

  begin
    insert into public.fm_focus_sessions (task_id, node_id, step_id, planned_minutes, started_at)
      values (task, timed, untimed, 25, now() - interval '1 minute');
    raise exception '別の一歩と行動を同じ集中に記録できた';
  exception when check_violation then null; end;
  begin
    insert into public.fm_focus_sessions (task_id, node_id, planned_minutes, started_at)
      values (task, goal, 25, now() - interval '1 minute');
    raise exception 'ゴールを行動として記録できた';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.fm_focus_sessions (task_id, node_id, planned_minutes, started_at)
      values (other_task, timed, 25, now() - interval '1 minute');
    raise exception '同じ本人の別タスクの行動を記録できた';
  exception when insufficient_privilege then null; end;
  insert into public.fm_focus_sessions (task_id, node_id, planned_minutes, started_at, ended_at, end_reason,
                                      task_kind, phase_key, goal_ids)
    values (task, timed, 25, now() - interval '1 minute', now(), 'action_done', 'other', 'other', array[old_goal]);
  if not exists (select from public.fm_focus_sessions where end_reason = 'action_done' and task_kind = 'report'
      and phase_key = 'revised' and goal_ids = array[goal, subgoal]) then raise exception '入力で工程の履歴を偽装できた'; end if;
  perform public.fm_upsert_focus_session(other_task, null, 25, started + interval '4 hours 30 minutes',
    started + interval '4 hours 30 minutes 45 seconds', true);
  if not exists (select from public.fm_focus_sessions where task_id = other_task and completed and end_reason = 'completed')
    then raise exception '旧版の訂正後も訂正前の終了理由が残った'; end if;
  delete from public.fm_tasks where id = task;
  if exists (select from public.fm_task_nodes where task_id = task)
    or exists (select from public.fm_focus_sessions where task_id = task)
    then raise exception 'タスクの削除で実績または節が残った'; end if;
end $$;

do $$
declare
  task uuid;
  action uuid;
  source_goal uuid;
  target_goal uuid;
  started timestamptz := now() - interval '12 hours';
begin
  insert into public.fm_tasks (title) values ('所属の変更') returning id into task;
  perform public.fm_replace_task_tree(task, '[
    {"key":"a","title":"構成","phase_key":"outline","is_action":false,"done_criteria":"揃う"},
    {"key":"b","title":"本文","phase_key":"draft","is_action":false,"done_criteria":"書けた"},
    {"key":"move","parent_key":"a","title":"移す","is_action":true},
    {"key":"stay","parent_key":"b","title":"残す","is_action":true}
  ]');
  select id into strict action from public.fm_task_nodes where task_id = task and title = '移す';
  select id into strict source_goal from public.fm_task_nodes where task_id = task and phase_key = 'outline';
  select id into strict target_goal from public.fm_task_nodes where task_id = task and phase_key = 'draft';
  perform public.fm_upsert_focus_session(task, action, 25, started, started + interval '1 minute', false);
  if exists (select from public.fm_task_time_actuals(task) where scope in ('kind','phase'))
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'task'
      and actual_seconds = 60 and timed_action_count = 1 and total_action_count = 2)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'goal'
      and node_id = source_goal and actual_seconds = 60)
    then raise exception '種類のない記録を種類・工程に含めたか、タスクやゴールの実績から落とした'; end if;

  update public.fm_tasks set kind = 'slides' where id = task;
  perform public.fm_upsert_focus_session(task, action, 25, started + interval '1 hour',
    started + interval '1 hour 2 minutes', true);
  perform public.fm_set_node_done(action, now(), current_date);
  update public.fm_task_nodes set parent_id = target_goal where id = action;
  if not exists (select from public.fm_task_time_actuals(task) where scope = 'goal' and node_id = source_goal
      and actual_seconds = 180 and session_count = 2 and timed_action_count = 0 and total_action_count = 0
      and timed_completed_action_count = 0 and completed_action_count = 0)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'goal' and node_id = target_goal
      and actual_seconds = 0 and session_count = 0 and timed_action_count = 0 and total_action_count = 2
      and timed_completed_action_count = 0 and completed_action_count = 1)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'phase' and phase_key = 'draft'
      and actual_seconds = 0 and total_action_count = 2 and completed_action_count = 1)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'kind' and task_kind = 'slides'
      and actual_seconds = 120 and timed_action_count = 1 and total_action_count = 2)
    then raise exception '行動の移動で過去の秒数または現在のゴール・工程の行動数が変わった'; end if;

  update public.fm_tasks set kind = 'report' where id = task;
  if not exists (select from public.fm_task_time_actuals(task, 'slides') where scope = 'kind' and task_kind = 'slides'
      and actual_seconds = 120 and session_count = 1 and total_action_count = 0 and completed_action_count = 0)
    or not exists (select from public.fm_task_time_actuals(task, 'slides') where scope = 'phase' and phase_key = 'outline'
      and actual_seconds = 120 and total_action_count = 0)
    or not exists (select from public.fm_task_time_actuals(task, 'report') where scope = 'kind' and task_kind = 'report'
      and actual_seconds = 0 and session_count = 0 and timed_action_count = 0 and total_action_count = 2
      and timed_completed_action_count = 0 and completed_action_count = 1)
    or not exists (select from public.fm_task_time_actuals(task, 'report') where scope = 'phase' and phase_key = 'draft'
      and actual_seconds = 0 and total_action_count = 2 and completed_action_count = 1)
    then raise exception '種類変更で過去の秒数または現在の種類の行動数が変わった'; end if;

  perform public.fm_upsert_focus_session(task, action, 25, started + interval '2 hours',
    started + interval '2 hours 3 minutes', true);
  if not exists (select from public.fm_task_time_actuals(task) where scope = 'task'
      and actual_seconds = 360 and session_count = 3 and timed_action_count = 1 and total_action_count = 2
      and timed_completed_action_count = 1 and completed_action_count = 1)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'goal' and node_id = target_goal
      and actual_seconds = 180 and session_count = 1 and timed_completed_action_count = 1 and completed_action_count = 1)
    then raise exception '移動後の再計測で行動を重複して数えたか、計測済みの件数が違う'; end if;
end $$;
rollback;
select 'task time actuals ok' as result;
