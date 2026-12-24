begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_task_nodes
  add column progress_percent smallint not null default 0,
  add constraint fm_task_node_progress check (progress_percent = 0 or (is_action and progress_percent in (25, 50, 75)));

create or replace function public.fm_edit_task_node(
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
  if p_change ? 'progress_percent' then
    if task_status <> 'open' or target is null or (p_change - 'progress_percent') <> '{}'::jsonb
       or not (p_change->'progress_percent' <@ '[0,25,50,75]'::jsonb)
       or jsonb_typeof(p_change->'progress_percent') <> 'number' then return false; end if;
    update public.fm_task_nodes
      set progress_percent = (p_change->>'progress_percent')::numeric::smallint, origin = 'user'
      where task_id = p_task_id and id = target and is_action and archived_at is null and done_at is null;
    if not found then return null; end if;
    return true;
  end if;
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

commit;
