begin;
alter table public.fm_tasks add column completed_step_ids uuid[], add column completed_placement_ids uuid[];

create or replace function public.fm_complete_task(p_task_id uuid, p_patch jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  task public.fm_tasks%rowtype;
  today date := coalesce((p_patch->>'plan_date')::date, ((now() at time zone 'Asia/Tokyo') - interval '4 hours')::date);
begin
  select * into task from public.fm_tasks where id = p_task_id for update;
  if not found then return; end if;
  if task.completed_at is null then
    task.completed_at := now();
    with steps as (
      update public.fm_task_steps set done_at = task.completed_at
        where task_id = p_task_id and done_at is null returning id
    ) select array_agg(id) into task.completed_step_ids from steps;
    with placements as (
      update public.fm_placements set outcome = case when plan_date = today then 'done' else 'dropped' end,
        done_at = case when plan_date = today then task.completed_at end
        where task_id = p_task_id and outcome = 'pending' and plan_date >= today returning id
    ) select array_agg(id) into task.completed_placement_ids from placements;
  end if;
  update public.fm_tasks t set
    status = 'done', completed_at = task.completed_at,
    completed_step_ids = task.completed_step_ids, completed_placement_ids = task.completed_placement_ids,
    title = coalesce(p_patch->>'title', t.title),
    goal = coalesce(p_patch->>'goal', t.goal),
    load = coalesce(p_patch->>'load', t.load),
    category_id = case when p_patch ? 'category_id' then (p_patch->>'category_id')::uuid else t.category_id end,
    due_at = case when p_patch ? 'due_at' then (p_patch->>'due_at')::timestamptz else t.due_at end,
    planned_at = case when p_patch ? 'planned_at' then (p_patch->>'planned_at')::timestamptz else t.planned_at end
  where t.id = p_task_id;
end $$;

-- 一歩や配置を戻すと、それらのトリガーが親のタスクを更新する。親の行の更新が終わってから戻す。
create function fm_private.undo_task_completion() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (select from public.fm_task_steps where task_id = old.id and done_at is null) then
    update public.fm_task_steps set done_at = null
      where task_id = old.id and id = any(old.completed_step_ids) and done_at = old.completed_at;
    update public.fm_placements set outcome = 'pending', done_at = null
      where task_id = old.id and id = any(old.completed_placement_ids) and (outcome = 'dropped' or done_at = old.completed_at);
  end if;
  return null;
end $$;
create function fm_private.clear_task_completion() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.completed_step_ids := null;
  new.completed_placement_ids := null;
  return new;
end $$;
revoke all on function fm_private.undo_task_completion(), fm_private.clear_task_completion() from public, anon, authenticated;
create trigger fm_clear_task_completion before update of status on public.fm_tasks for each row
  when (old.status = 'done' and new.status <> 'done') execute function fm_private.clear_task_completion();
create trigger fm_undo_task_completion after update of status on public.fm_tasks for each row
  when (old.status = 'done' and new.status <> 'done') execute function fm_private.undo_task_completion();
commit;
