begin;

create function public.fm_create_open_task(p_task jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid;
begin
  insert into public.fm_tasks (title, category_id, due_at, planned_at, source, goal, external_id, kind, quantity, decompose_failed)
    values (p_task->>'title', (p_task->>'category_id')::uuid, (p_task->>'due_at')::timestamptz,
      (p_task->>'planned_at')::timestamptz, p_task->>'source', coalesce(p_task->>'goal', ''), p_task->>'external_id',
      p_task->>'kind', (p_task->>'quantity')::integer, true)
    returning id into task;
  insert into public.fm_task_nodes (task_id, title, is_action, origin)
    values (task, p_task->>'title', true, 'ai');
  return task;
end $$;

create function fm_private.ensure_open_task_action() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.fm_task_steps (user_id, task_id, title)
    select t.user_id, t.id, t.title from public.fm_tasks t
      where t.id = new.id and t.status = 'open' and not exists (
        select from public.fm_task_nodes n where n.task_id = t.id and n.is_action and n.archived_at is null
      );
  return null;
end $$;
revoke all on function fm_private.ensure_open_task_action() from public, anon, authenticated;
create trigger fm_open_task_action after update of status on public.fm_tasks
  for each row when (old.status <> 'open' and new.status = 'open') execute function fm_private.ensure_open_task_action();
create constraint trigger fm_call_task_action after insert on public.fm_tasks
  deferrable initially deferred for each row when (new.status = 'open' and new.source = 'call')
  execute function fm_private.ensure_open_task_action();

-- 元の木の入れ替えと同じロックの中で、分類と根の完了基準も確定する。
create function public.fm_save_task_tree(
  p_task_id uuid, p_nodes jsonb, p_expected_done_ids uuid[], p_expected_updated_at timestamptz,
  p_kind text, p_quantity integer, p_goal text
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
begin
  result := public.fm_replace_task_tree(p_task_id, p_nodes, p_expected_done_ids, p_expected_updated_at);
  if result is null or result ? 'conflict' then return result; end if;
  update public.fm_tasks set kind = p_kind, quantity = p_quantity, goal = coalesce(nullif(goal, ''), p_goal)
    where id = p_task_id;
  return result;
end $$;

-- 終了理由だけが欠けないよう、再送・退避への対応と開始時の写しは既存の処理に任せる。
create function public.fm_finish_focus_session(
  p_task_id uuid, p_step_id uuid, p_planned_minutes integer, p_started_at timestamptz,
  p_ended_at timestamptz, p_completed boolean, p_paused_seconds integer, p_end_reason text
) returns table(id uuid)
language plpgsql security invoker set search_path = '' as $$
declare
  session_id uuid;
begin
  if p_step_id is null or p_ended_at is null or p_end_reason is null
    or p_end_reason not in ('timer_done','action_done','stopped','abandoned')
    or p_completed is distinct from (p_end_reason = 'action_done')
    then raise check_violation using message = 'invalid focus end'; end if;
  select f.id into session_id from public.fm_upsert_focus_session(
    p_task_id, p_step_id, p_planned_minutes, p_started_at, p_ended_at, p_completed, p_paused_seconds
  ) f;
  if not found then return; end if;
  update public.fm_focus_sessions f set end_reason = p_end_reason where f.id = session_id;
  return query select session_id;
end $$;

-- タスクを先にロックし、編集、兄弟の並べ替え、完了の反映を一緒に確定する。
create function public.fm_edit_task_node(
  p_task_id uuid, p_node_id uuid, p_expected_updated_at timestamptz, p_change jsonb
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  version timestamptz;
  task_status text;
  target uuid := p_node_id;
  parent uuid;
  action boolean;
  slot integer := (p_change->>'position')::integer;
  shifted_ai uuid[];
begin
  select updated_at, status into version, task_status from public.fm_tasks where id = p_task_id for update;
  if not found then return null; end if;
  if version is distinct from p_expected_updated_at then return false; end if;
  if target is null then
    if task_status <> 'open' then return false; end if;
    parent := (p_change->>'parent_id')::uuid;
    if parent is not null and not exists (select from public.fm_task_nodes
      where task_id = p_task_id and id = parent and not is_action and archived_at is null)
      then return null; end if;
    insert into public.fm_task_nodes (task_id, parent_id, title, done_criteria, is_action, position, origin)
      select p_task_id, parent, p_change->>'title', p_change->>'done_criteria', (p_change->>'is_action')::boolean,
        coalesce(max(position), -1) + 1, 'user' from public.fm_task_nodes
        where task_id = p_task_id and parent_id is not distinct from parent and archived_at is null
      returning id into target;
  else
    select parent_id, is_action into parent, action from public.fm_task_nodes
      where task_id = p_task_id and id = target and archived_at is null;
    if not found then return null; end if;
    if task_status <> 'open' and not (task_status = 'done' and action
      and (p_change - 'plan_date') = '{"done_at":null}'::jsonb) then return false; end if;
    if (p_change->>'archive')::boolean then
      if exists (select from public.fm_task_nodes where task_id = p_task_id and parent_id = target and archived_at is null)
        then return false; end if;
      if action and not exists (select from public.fm_task_nodes where task_id = p_task_id
          and id <> target and is_action and archived_at is null and done_at is null)
        then return false; end if;
      update public.fm_task_nodes set archived_at = clock_timestamp() where id = target;
      return true;
    end if;
    if p_change ?| array['title','done_criteria'] then
      update public.fm_task_nodes set title = coalesce(p_change->>'title', title),
        done_criteria = coalesce(p_change->>'done_criteria', done_criteria) where id = target;
    end if;
    if p_change ? 'done_at' then
      perform public.fm_set_node_done(target, (p_change->>'done_at')::timestamptz, (p_change->>'plan_date')::date);
      if not found then raise check_violation using message = 'expected active action'; end if;
    end if;
  end if;

  if slot is not null then
    -- guard_task_node は位置の変更も本人編集として扱う。対象以外の兄弟は元の作り手を維持する。
    with siblings as (
      select id, origin, row_number() over (order by position, id) - 1 as idx from public.fm_task_nodes
        where task_id = p_task_id and parent_id is not distinct from parent and id <> target and archived_at is null
    ), positions as (
      select id, origin, case when idx >= slot then idx + 1 else idx end as pos from siblings
      union all select target, 'user', least(count(*), greatest(slot, 0)) from siblings
    ), moved as (
      update public.fm_task_nodes n set position = p.pos from positions p
        where n.id = p.id and n.position <> p.pos returning p.id, p.origin
    )
    select array_agg(id) into shifted_ai from moved where origin = 'ai';
    if shifted_ai is not null then
      update public.fm_task_nodes set origin = 'ai' where id = any(shifted_ai);
    end if;
  end if;
  return true;
end $$;

revoke all on function public.fm_create_open_task(jsonb), public.fm_save_task_tree(uuid,jsonb,uuid[],timestamptz,text,integer,text),
  public.fm_finish_focus_session(uuid,uuid,integer,timestamptz,timestamptz,boolean,integer,text),
  public.fm_edit_task_node(uuid,uuid,timestamptz,jsonb) from public, anon;
grant execute on function public.fm_create_open_task(jsonb), public.fm_save_task_tree(uuid,jsonb,uuid[],timestamptz,text,integer,text),
  public.fm_finish_focus_session(uuid,uuid,integer,timestamptz,timestamptz,boolean,integer,text),
  public.fm_edit_task_node(uuid,uuid,timestamptz,jsonb) to authenticated;

commit;
