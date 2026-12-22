begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 行動1個ごとの大きさ。見積もる前に作った行動とゴールでは空のままにする。
alter table public.fm_task_nodes
  add column minutes integer check (minutes between 5 and 180),
  add column minutes_source text check (minutes_source in ('stated', 'observed', 'table', 'llm', 'default')),
  add column demand_cognitive integer check (demand_cognitive between 1 and 3),
  add column demand_physical integer check (demand_physical between 1 and 3),
  add column demand_emotional integer check (demand_emotional between 1 and 3),
  add column splittable boolean,
  add column ai_assist text check (ai_assist in ('none', 'prep')),
  add column place text check (place in ('home', 'work', 'away')),
  add constraint fm_task_nodes_minutes_source_pair check ((minutes is null) = (minutes_source is null)),
  add constraint fm_task_nodes_size_action check (is_action or num_nonnulls(
    minutes, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist, place) = 0);

-- 配列内では key と parent_key を使い、残すゴールに足す場合だけ既存の parent_id を指定する。大きさは省略できる。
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
         'minutes','minutes_source','demand_cognitive','demand_physical','demand_emotional','splittable','ai_assist','place'] <> '{}'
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
      minutes, minutes_source, demand_cognitive, demand_physical, demand_emotional, splittable, ai_assist, place)
    select i.id, p_task_id, i.parent_id, n->>'title', n->>'done_criteria', (n->>'is_action')::boolean,
           coalesce(p.last_position, -1) + row_number() over (partition by i.parent_id order by ord), n->>'phase_key', 'ai',
           (n->>'minutes')::integer, n->>'minutes_source', (n->>'demand_cognitive')::integer,
           (n->>'demand_physical')::integer, (n->>'demand_emotional')::integer, (n->>'splittable')::boolean,
           n->>'ai_assist', n->>'place'
    from incoming i left join last_positions p on p.parent_id is not distinct from i.parent_id;

  update public.fm_tasks set decompose_failed = false where id = p_task_id and decompose_failed;
  return jsonb_build_object('nodes', jsonb_array_length(p_nodes), 'actions', action_count);
end $$;

commit;
