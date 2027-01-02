begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 本人の明言が競合し、同一対応を一時的に候補へ戻した間も、再評価に必要な端点を守る。
-- 候補の根拠や関係を公開せず、本人に保護対象の ID だけを返す。
create function fm_private.protected_link_endpoints() returns table(task_id uuid, id uuid)
language sql stable security definer set search_path = '' as $$
  select distinct e.task, e.node from public.fm_task_links l
    cross join lateral (values (l.live_from,l.from_node),(l.live_to,l.to_node)) e(task,node)
  where l.user_id = (select auth.uid()) and l.expired_at is null and e.task is not null and e.node is not null
    and (l.state in ('confirmed','unknown') or (l.state = 'candidate' and l.kind = 'same'
      and l.evidence->>'source' = 'owner' and not l.from_missing and not l.to_missing))
$$;
revoke all on function fm_private.protected_link_endpoints() from public, anon, authenticated;
grant execute on function fm_private.protected_link_endpoints() to authenticated;

-- 先行・後続の工程も残す。祖先は既存の木の処理で残す。
create view public.fm_protected_link_nodes with (security_invoker = true) as
with recursive linked(task_id,id) as (
  select task_id,id from fm_private.protected_link_endpoints()
  union
  select n.task_id,n.id from linked l
    join public.fm_task_nodes a on a.task_id = l.task_id and a.id = l.id
    join public.fm_task_nodes n on n.task_id = l.task_id and n.archived_at is null
      and (a.id = any(n.after_ids) or n.id = any(a.after_ids))
)
select task_id,id from linked;
revoke all on public.fm_protected_link_nodes from public, anon, authenticated;
grant select on public.fm_protected_link_nodes to authenticated;

-- fm_insert_task_nodes / fm_update_task_nodes が旧工程表へ新しい順番を反映した後、
-- 一括で動いた兄弟の数によらず、変更した木ごとに一度だけ検査する。
create function fm_private.guard_linked_dependencies() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  tree record;
begin
  if tg_op = 'UPDATE' then
    if not exists (select from changed n join previous o using (id)
      where (n.parent_id,n.after_ids,n.position,n.archived_at,n.is_action)
        is distinct from (o.parent_id,o.after_ids,o.position,o.archived_at,o.is_action)) then return null; end if;
  end if;
  for tree in select distinct user_id, task_id from changed order by user_id, task_id loop
    if not exists (select from public.fm_task_links where user_id = tree.user_id and state = 'confirmed'
      and expired_at is null and (from_task = tree.task_id or to_task = tree.task_id)) then continue; end if;
    perform pg_advisory_xact_lock(hashtextextended('fm_task_links:' || tree.user_id, 0));
    if fm_private.task_link_cycle(tree.user_id, null, tree.task_id) then
      raise sqlstate 'FML01' using message = 'task link cycle';
    end if;
  end loop;
  return null;
end $$;
revoke all on function fm_private.guard_linked_dependencies() from public, anon, authenticated;
create trigger fm_validate_inserted_links after insert on public.fm_task_nodes
  referencing new table as changed for each statement execute function fm_private.guard_linked_dependencies();
create trigger fm_validate_updated_links after update on public.fm_task_nodes
  referencing old table as previous new table as changed for each statement execute function fm_private.guard_linked_dependencies();

-- 20261226030101 の置換処理に linked_ids を追加。旧端末の引数と検査、元の origin は維持する。
create or replace function public.fm_replace_task_tree(
  p_task_id uuid, p_nodes jsonb, p_expected_done_ids uuid[] default null,
  p_expected_updated_at timestamptz default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  task public.fm_tasks%rowtype;
  done_ids uuid[];
  keep_ids uuid[];
  linked_ids uuid[];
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

  select coalesce(array_agg(id), '{}') into linked_ids from public.fm_protected_link_nodes
    where task_id = p_task_id;
  -- 完了・本人編集・リンクの祖先は現役のまま残し、実績だけが残る枝と以前の退避先は別にたどる。
  with recursive history as (
    select unnest(goal_ids || node_id) as id from public.fm_focus_sessions
      where task_id = p_task_id and node_id is not null
    union
    select id from public.fm_task_nodes where task_id = p_task_id and archived_at is not null
  ), protected as (
    select id, parent_id, archived_at is null and (origin = 'user' or id = any(done_ids) or id = any(linked_ids)) as active
    from public.fm_task_nodes where task_id = p_task_id
      and (origin = 'user' or id = any(done_ids) or id = any(linked_ids) or id in (select id from history))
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

commit;
