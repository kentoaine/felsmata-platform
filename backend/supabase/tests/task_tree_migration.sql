do $$ begin
  if (select count(*) from public.fm_task_nodes) <> 9
    or exists (select from public.fm_task_nodes where task_id in (md5('inbox-empty')::uuid, md5('done-empty')::uuid))
    or not exists (select from public.fm_task_nodes n join public.fm_task_steps s on s.id = n.id
      join public.fm_tasks t on t.id = n.task_id where t.id = md5('empty')::uuid and t.decompose_failed
      and n.title = t.title and n.is_action and n.origin = 'ai' and n.done_at is null and s.minutes = 25)
    or exists (
      select from public.fm_task_steps s full join (select * from public.fm_task_nodes where is_action) n using (id)
      where (s.task_id, s.user_id, s.title, s.phase_id, s.position, s.done_at)
        is distinct from (n.task_id, n.user_id, n.title, n.parent_id, n.position, n.done_at)
    ) or (select array_agg(minutes order by position) from public.fm_task_steps where task_id <> md5('empty')::uuid) <> '{5,20,10,25,10}'
    or not exists (select from public.fm_task_nodes where id = md5('first')::uuid and not is_action
      and done_at = (select done_at from public.fm_task_steps where id = md5('b')::uuid)
      and phase_key = 'outline' and done_criteria = '順番を決める' and position = 2)
    then raise exception '工程・順番・完了時刻・旧版の分数を保って移行できない'; end if;

  if not exists (select from public.fm_task_nodes where id = md5('skipped')::uuid and not is_action
      and done_at is null and archived_at is null and phase_key = 'draft')
    or exists (select from public.fm_task_nodes where parent_id = md5('skipped')::uuid)
    or not exists (select from public.fm_task_nodes where id = md5('last')::uuid and not is_action
      and done_at is null and done_criteria = '組み立て' and position = 8)
    or (select count(done_at) from public.fm_task_nodes where parent_id = md5('last')::uuid) <> 1
    then raise exception '省略した工程または一部だけ完了した工程の移行が違う'; end if;

  if (select count(*) from public.fm_focus_sessions) <> 5
    or not exists (select from public.fm_focus_sessions f join public.fm_task_nodes n on f.node_id = n.id
      where f.node_id = md5('b')::uuid and f.node_id = f.step_id and f.task_kind = 'slides' and f.phase_key = 'outline'
        and f.goal_ids = array[md5('first')::uuid] and f.end_reason = 'completed'
        and f.started_at = n.started_at and f.paused_seconds = 12)
    or not exists (select from public.fm_focus_sessions f join public.fm_task_nodes n on f.node_id = n.id
      where f.node_id = md5('d')::uuid and f.started_at < now() - interval '24 hours'
        and f.started_at = n.started_at and f.goal_ids = '{}' and f.task_kind is null and f.end_reason = 'completed')
    or not exists (select from public.fm_focus_sessions where step_id is null and node_id is null
      and task_kind = 'slides' and goal_ids = '{}' and phase_key is null and end_reason = 'completed')
    or not exists (select from public.fm_focus_sessions f join public.fm_task_nodes n on f.node_id = n.id
      where f.node_id = md5('c')::uuid and f.started_at = n.started_at and f.ended_at is not null
        and not f.completed and f.end_reason = 'stopped' and f.phase_key = 'build'
        and f.goal_ids = array[md5('last')::uuid] and f.paused_seconds = 10)
    or not exists (select from public.fm_focus_sessions where node_id = md5('c')::uuid
      and ended_at is null and end_reason is null and task_kind = 'slides' and goal_ids = array[md5('last')::uuid])
    then raise exception '古い記録・一歩なし・中断・未終了の実績の移行が違う'; end if;
end $$;

create temporary table original_nodes as select * from public.fm_task_nodes;
create temporary table original_sessions as select * from public.fm_focus_sessions;
set role fm_migrator;
\ir ../migrations/20261218000102_fm_task_node_sync.sql
reset role;
do $$ begin
  if exists (table original_nodes except table public.fm_task_nodes)
    or exists (table public.fm_task_nodes except table original_nodes)
    or exists (table original_sessions except table public.fm_focus_sessions)
    or exists (table public.fm_focus_sessions except table original_sessions)
    then raise exception '移行の再実行で木または実績が変わった'; end if;
end $$;
delete from auth.users where id = md5('tree-migration')::uuid;
select 'task tree migration ok' as result;
