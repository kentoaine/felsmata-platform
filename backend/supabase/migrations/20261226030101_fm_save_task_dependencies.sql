begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.detach_task_action() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'DELETE' or new.archived_at is not null then
    update public.fm_task_nodes set after_ids = array_remove(after_ids, old.id)
      where task_id = old.task_id and archived_at is null and old.id = any(after_ids);
  end if;
  return null;
end $$;
revoke all on function fm_private.detach_task_action() from public, anon, authenticated;
create trigger fm_detach_task_action after delete or update of archived_at on public.fm_task_nodes
  for each row when (old.is_action and old.archived_at is null) execute function fm_private.detach_task_action();

-- sync_task_tree が旧表に投影した深さ優先の通し番号を使う。未指定の行動は木の前方すべてを待つ。
create function fm_private.verify_task_dependencies() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  task uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  for task in select distinct c.task_id from changed c
    where exists (select from public.fm_task_nodes n where n.task_id = c.task_id
      and n.archived_at is null and cardinality(n.after_ids) > 0)
  loop
    if exists (
      with recursive actions as (
        select n.id, coalesce(n.after_ids, array_agg(n.id) over (
          order by s.position, s.id rows between unbounded preceding and 1 preceding)) as predecessors
        from public.fm_task_nodes n join public.fm_task_steps s on s.id = n.id and s.task_id = n.task_id
        where n.task_id = task and n.is_action and n.archived_at is null
      ), dependencies (id, prerequisite) as (
        select id, unnest(predecessors) from actions
        union
        select d.id, unnest(a.predecessors) from dependencies d join actions a on a.id = d.prerequisite
      )
      select from dependencies d where d.id = d.prerequisite
        or not exists (select from actions a where a.id = d.prerequisite)
    ) then raise check_violation using message = 'invalid task action dependency'; end if;
  end loop;
  return null;
end $$;
revoke all on function fm_private.verify_task_dependencies() from public, anon, authenticated;
create trigger fm_verify_inserted_dependencies after insert on public.fm_task_nodes
  referencing new table as changed for each statement execute function fm_private.verify_task_dependencies();
create trigger fm_verify_updated_dependencies after update on public.fm_task_nodes
  referencing new table as changed for each statement execute function fm_private.verify_task_dependencies();

create or replace function public.fm_replace_task_tree(
  p_task_id uuid, p_nodes jsonb, p_expected_done_ids uuid[] default null,
  p_expected_updated_at timestamptz default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  task public.fm_tasks%rowtype;
  done_ids uuid[];
  keep_ids uuid[];
  history_ids uuid[];
  node_ids jsonb;
  action_count int;
begin
  select * into task from public.fm_tasks where id = p_task_id for update;
  if not found then return null; end if;
  select coalesce(array_agg(id), '{}') into done_ids from public.fm_task_nodes
    where task_id = p_task_id and is_action and archived_at is null and done_at is not null;
  if task.status <> 'open' or (p_expected_updated_at is not null and p_expected_updated_at <> task.updated_at)
     or (p_expected_done_ids is not null and not (done_ids @> p_expected_done_ids and done_ids <@ p_expected_done_ids)) then
    return jsonb_build_object('conflict', true);
  end if;

  if jsonb_typeof(p_nodes) is distinct from 'array' or jsonb_array_length(p_nodes) not between 1 and 60 then
    raise check_violation using message = 'expected 1 to 60 nodes';
  end if;
  if exists (
    select from jsonb_array_elements(p_nodes) n
    where jsonb_typeof(n) <> 'object'
       or n - array['key','parent_key','parent_id','title','is_action','done_criteria','phase_key',
         'minutes','minutes_source','demand_cognitive','demand_physical','demand_emotional','splittable','ai_assist','place',
         'after','skippable','needs'] <> '{}'
       or jsonb_typeof(n->'key') is distinct from 'string' or n->>'key' !~ '^[A-Za-z0-9_-]{1,64}$'
       or jsonb_typeof(n->'title') is distinct from 'string' or btrim(n->>'title') = ''
       or jsonb_typeof(n->'is_action') is distinct from 'boolean'
       or jsonb_typeof(n->'parent_key') not in ('string','null')
       or jsonb_typeof(n->'parent_id') not in ('string','null')
       or n->>'parent_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (n->>'parent_key' is not null and n->>'parent_id' is not null)
       or jsonb_typeof(n->'phase_key') not in ('string','null')
       or jsonb_typeof(n->'done_criteria') not in ('string','null') or btrim(n->>'done_criteria') = ''
       or exists (select from unnest(array['minutes','demand_cognitive','demand_physical','demand_emotional']) size
         where jsonb_typeof(n->size) not in ('number','null') or n->>size !~ '^[0-9]{1,3}$')
       or jsonb_typeof(n->'minutes_source') not in ('string','null')
       or jsonb_typeof(n->'splittable') not in ('boolean','null')
       or jsonb_typeof(n->'ai_assist') not in ('string','null')
       or jsonb_typeof(n->'place') not in ('string','null')
       or jsonb_typeof(n->'skippable') <> 'boolean'
       or jsonb_typeof(n->'needs') <> 'array'
       or jsonb_path_exists(n->'needs', '$[*] ? (@.type() != "string")')
       or case when jsonb_typeof(n->'after') = 'array' then
            jsonb_array_length(n->'after') > 39
            or jsonb_path_exists(n->'after', '$[*] ? (@.type() != "string")')
            or jsonb_array_length(n->'after') <> (select count(distinct dep) from jsonb_array_elements(n->'after') dep)
          else n->>'after' is not null end
  ) then raise check_violation using message = 'invalid task node'; end if;

  select jsonb_object_agg(n->>'key', gen_random_uuid()), count(*) filter (where (n->>'is_action')::boolean)
    into node_ids, action_count from jsonb_array_elements(p_nodes) n;
  if action_count not between 1 and 40 or (select count(*) from jsonb_object_keys(node_ids)) <> jsonb_array_length(p_nodes)
    or exists (
      select from jsonb_array_elements(p_nodes) n
      where (n->>'parent_key' is not null and not (node_ids ? (n->>'parent_key')))
        or (not (n->>'is_action')::boolean and not exists (
          select from jsonb_array_elements(p_nodes) c where c->>'parent_key' = n->>'key'
        ))
    ) then raise check_violation using message = 'invalid task tree'; end if;

  -- 完了・本人編集の祖先は現役のまま残し、実績だけが残る枝と以前の退避先は別にたどる。
  with recursive history as (
    select unnest(goal_ids || node_id) as id from public.fm_focus_sessions
      where task_id = p_task_id and node_id is not null
    union
    select id from public.fm_task_nodes where task_id = p_task_id and archived_at is not null
  ), protected as (
    select id, parent_id, archived_at is null and (origin = 'user' or id = any(done_ids)) as active
    from public.fm_task_nodes where task_id = p_task_id
      and (origin = 'user' or id = any(done_ids) or id in (select id from history))
    union
    select p.id, p.parent_id, c.active from protected c
      join public.fm_task_nodes p on p.id = c.parent_id and p.task_id = p_task_id
  )
  select coalesce(array_agg(id) filter (where active), '{}'), coalesce(array_agg(id) filter (where not active), '{}')
    into keep_ids, history_ids from protected;

  if exists (
    select from jsonb_array_elements(p_nodes) n
    where n->>'parent_id' is not null and not exists (
      select from public.fm_task_nodes g
      where g.task_id = p_task_id and g.id = (n->>'parent_id')::uuid and g.id = any(keep_ids)
        and not g.is_action and g.archived_at is null
    )
  ) then
    raise check_violation using message = 'parent must be a retained goal';
  end if;

  with recursive preserved as (
    select unnest(keep_ids) as id
    union
    select n.id from preserved p
      join public.fm_task_nodes n on n.parent_id = p.id and n.task_id = p_task_id and n.archived_at is null
      where not exists (select from jsonb_array_elements(p_nodes) item where (item->>'parent_id')::uuid = p.id)
  )
  select coalesce(array_agg(id), '{}') into keep_ids from preserved;
  if cardinality(keep_ids) + jsonb_array_length(p_nodes) > 60 or
    (select count(*) from public.fm_task_nodes where task_id = p_task_id and id = any(keep_ids) and is_action) + action_count > 40
    then raise check_violation using message = 'task tree exceeds capacity'; end if;

  delete from public.fm_task_nodes where task_id = p_task_id and archived_at is null
    and not (id = any(keep_ids)) and not (id = any(history_ids));
  update public.fm_task_nodes set archived_at = now() where task_id = p_task_id and archived_at is null
    and not (id = any(keep_ids));

  with incoming as (
    select (node_ids->>(n->>'key'))::uuid as id,
           coalesce((node_ids->>(n->>'parent_key'))::uuid, (n->>'parent_id')::uuid) as parent_id, n, ord
      from jsonb_array_elements(p_nodes) with ordinality as x(n, ord)
  ), last_positions as (
    select parent_id, max(position) as last_position from public.fm_task_nodes
      where task_id = p_task_id and archived_at is null group by parent_id
  )
  insert into public.fm_task_nodes (id, task_id, parent_id, title, done_criteria, is_action, position, phase_key, origin,
      minutes, minutes_source, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist, place,
      after_ids, skippable, needs)
    select i.id, p_task_id, i.parent_id, n->>'title', n->>'done_criteria', (n->>'is_action')::boolean,
           coalesce(p.last_position, -1) + row_number() over (partition by i.parent_id order by ord), n->>'phase_key', 'ai',
           (n->>'minutes')::integer, n->>'minutes_source', (n->>'demand_cognitive')::integer,
           (n->>'demand_physical')::integer, (n->>'demand_emotional')::integer, (n->>'splittable')::boolean,
           n->>'ai_assist', n->>'place',
           case when n->>'after' is not null then array(
             select case when dep = any(keep_ids::text[]) then dep::uuid else (node_ids->>dep)::uuid end
               from jsonb_array_elements_text(n->'after') dep) end,
           coalesce((n->>'skippable')::boolean, false),
           case when n ? 'needs' then array(select jsonb_array_elements_text(n->'needs')) end
    from incoming i left join last_positions p on p.parent_id is not distinct from i.parent_id;

  update public.fm_tasks set decompose_failed = false where id = p_task_id and decompose_failed;
  return jsonb_build_object('nodes', jsonb_array_length(p_nodes), 'actions', action_count);
end $$;

-- 既存の7引数を保ち、配列に加えて理解と木の組も同じロック内で受け付ける。
create or replace function public.fm_save_task_tree(
  p_task_id uuid, p_nodes jsonb, p_expected_done_ids uuid[], p_expected_updated_at timestamptz,
  p_kind text, p_quantity integer, p_goal text
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  result jsonb;
  summary jsonb;
begin
  if jsonb_typeof(p_nodes) = 'object' then
    if jsonb_typeof(p_nodes->'brief') is distinct from 'object' or p_nodes - array['brief','nodes'] <> '{}'
      then raise check_violation using message = 'invalid task brief'; end if;
    summary := p_nodes->'brief';
    p_nodes := p_nodes->'nodes';
  end if;
  result := public.fm_replace_task_tree(p_task_id, p_nodes, p_expected_done_ids, p_expected_updated_at);
  if result is null or result ? 'conflict' then return result; end if;
  update public.fm_tasks set kind = p_kind, quantity = p_quantity, goal = coalesce(nullif(goal, ''), p_goal),
      brief = summary where id = p_task_id;
  return result;
end $$;

commit;
