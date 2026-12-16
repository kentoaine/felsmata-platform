do $$ begin
  if (select count(*) from public.fm_task_nodes) <> 6
    or exists (select from public.fm_task_nodes where task_id = md5('empty')::uuid)
    or exists (
      select from public.fm_task_steps s full join (select * from public.fm_task_nodes where is_action) n using (id)
      where (s.task_id, s.user_id, s.title, s.phase_id, s.position, s.done_at)
        is distinct from (n.task_id, n.user_id, n.title, n.parent_id, n.position, n.done_at)
    ) or (select array_agg(minutes order by position) from public.fm_task_steps) <> '{5,20,10,25}'
    or not exists (select from public.fm_task_nodes where id = md5('first')::uuid and not is_action
      and done_at = (select done_at from public.fm_task_steps where id = md5('b')::uuid)
      and phase_key = 'outline' and done_criteria = '順番を決める' and position = 2)
    or not exists (select from public.fm_task_nodes where id = md5('last')::uuid and not is_action
      and done_at is null and done_criteria = '組み立て' and position = 8)
    then raise exception '工程・順番・完了時刻・旧版の分数を保って移行できない'; end if;

  if not exists (select from public.fm_focus_sessions f join public.fm_task_nodes n on f.node_id = n.id
    where f.node_id = f.step_id and f.task_kind = 'slides' and f.phase_key = 'outline'
      and f.goal_ids = array[md5('first')::uuid] and f.end_reason = 'completed'
      and f.started_at = n.started_at and f.paused_seconds = 12) then raise exception '旧実績の移行漏れ'; end if;
end $$;

create temporary table original_nodes as select * from public.fm_task_nodes;
create temporary table original_sessions as select * from public.fm_focus_sessions;
\ir ../migrations/20261218000102_fm_task_node_sync.sql
do $$ begin
  if exists (table original_nodes except table public.fm_task_nodes)
    or exists (table public.fm_task_nodes except table original_nodes)
    or exists (table original_sessions except table public.fm_focus_sessions)
    or exists (table public.fm_focus_sessions except table original_sessions)
    then raise exception '移行の再実行で木または実績が変わった'; end if;
end $$;
delete from auth.users where id = md5('tree-migration')::uuid;
select 'task tree migration ok' as result;
