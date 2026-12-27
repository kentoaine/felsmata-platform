begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create table public.fm_preparation_receipts (
  task_id uuid not null references public.fm_tasks(id) on delete cascade,
  node_id uuid not null,
  received_at timestamptz not null default clock_timestamp(),
  primary key (task_id, node_id),
  foreign key (task_id, node_id) references public.fm_task_nodes(task_id, id) on delete cascade
);
alter table public.fm_preparation_receipts enable row level security;
revoke all on public.fm_preparation_receipts from public, anon, authenticated;
grant select (task_id, node_id) on public.fm_preparation_receipts to authenticated;
create policy fm_preparation_receipts_own on public.fm_preparation_receipts for select to authenticated
  using (exists (select from public.fm_tasks t where t.id = task_id and t.user_id = (select auth.uid())));

create function fm_private.clear_preparation_receipt() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.fm_preparation_receipts where task_id = old.task_id and node_id = old.id;
  return null;
end $$;
revoke all on function fm_private.clear_preparation_receipt() from public, anon, authenticated;
create trigger fm_clear_preparation_receipt after update of prep_requested on public.fm_task_nodes
  for each row when (old.prep_requested and not new.prep_requested)
  execute function fm_private.clear_preparation_receipt();

create function fm_private.list_task_nodes(p_user uuid, p_task uuid, p_actions uuid[], p_requests boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with recursive tree as (
    select * from fm_private.mcp_task_nodes(p_user,p_task)
  ), visible as (
    select * from tree where p_actions is null or (is_action and id = any(p_actions))
    union
    select p.* from visible c join tree p on p.id = c.parent_id where p_actions is not null
  )
  select coalesce(jsonb_agg((to_jsonb(v) - 'ordinal')
      || case when v.is_action then jsonb_strip_nulls(jsonb_build_object(
        'minutes',n.minutes, 'ai_assist',n.ai_assist,
        'after',case when n.after_ids <@ array(select id from visible where is_action) then n.after_ids end,
        'prep_requested',case when p_requests and n.prep_requested then true end))
        else '{}'::jsonb end order by v.ordinal),'[]')
    from visible v join public.fm_task_nodes n on n.task_id = p_task and n.id = v.id and n.user_id = p_user
$$;
revoke all on function fm_private.list_task_nodes(uuid,uuid,uuid[],boolean) from public, anon, authenticated;

create or replace function public.fm_mcp_tasks(p_token_hash text, p_updated_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',t.id,'title',t.title,'goal',t.goal,'due_at',t.due_at,'planned_at',t.planned_at,'updated_at',t.updated_at,
    'nodes',tree.nodes,'steps',(select coalesce(jsonb_agg(jsonb_build_object(
      'title',n->'title','minutes',25,'done',n->'done') order by pos),'[]')
      from jsonb_array_elements(tree.nodes) with ordinality as items(n,pos) where n->'is_action' = 'true')
  ) order by t.due_at nulls last,t.id),'[]')
  from public.fm_tasks t cross join lateral fm_private.list_task_nodes(u,t.id,null,false) tree(nodes)
  where t.user_id = u and t.status = 'open' and (p_updated_since is null or t.updated_at > p_updated_since));
end $$;

create or replace function public.fm_mcp_requested_preparations(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  if fm_private.preparation_access(g.user_id,g.id) <> 'allowed' then return '[]'; end if;
  return (
    with requested as (
      select t.id,t.title,t.goal,t.due_at,t.updated_at,
        fm_private.list_task_nodes(g.user_id,t.id,array_agg(n.id),true) nodes
      from public.fm_task_nodes n join public.fm_tasks t on t.id = n.task_id and t.user_id = n.user_id
      where n.user_id = g.user_id and n.prep_requested and n.is_action and n.done_at is null and n.archived_at is null
        and t.status = 'open' and t.completed_at is null
        and not exists (select from public.fm_task_preparations b where b.task_id = n.task_id and b.node_id = n.id)
      group by t.id
    )
    select coalesce(jsonb_agg(to_jsonb(r) order by r.due_at nulls last,r.id),'[]') from requested r where r.nodes <> '[]'
  );
end $$;

create or replace function public.fm_mcp_preparation_target(p_token_hash text, p_action uuid, p_updated_since timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  return (
    with selected as materialized (
      select t.id,t.title,t.goal,t.due_at,t.updated_at,
        fm_private.list_task_nodes(g.user_id,t.id,array[p_action],
          n.prep_requested and fm_private.preparation_access(g.user_id,g.id) = 'allowed') nodes
      from public.fm_tasks t join public.fm_task_nodes n on n.task_id = t.id and n.user_id = t.user_id
      where t.user_id = g.user_id and t.status = 'open' and t.completed_at is null
        and (p_updated_since is null or t.updated_at > p_updated_since)
        and n.id = p_action and n.is_action and n.done_at is null and n.archived_at is null
        and not exists (select from public.fm_task_preparations b where b.task_id = t.id and b.node_id = n.id)
    )
    select coalesce(jsonb_agg(to_jsonb(t)),'[]') from selected t where t.nodes <> '[]'
  );
end $$;

create function public.fm_mcp_received_preparations(p_token_hash text, p_actions jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  saved boolean;
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  if fm_private.preparation_access(g.user_id,g.id) <> 'allowed' or jsonb_typeof(p_actions) is distinct from 'array'
    then return 'false'; end if;
  if jsonb_array_length(p_actions) not between 1 and 1024 then return 'false'; end if;
  with requested as (
    select distinct a.id,a.updated_at from jsonb_to_recordset(p_actions) as a(id uuid,updated_at timestamptz)
  ), current_actions as materialized (
    select n.task_id,n.id from requested a
      join public.fm_task_nodes n on n.id = a.id and n.user_id = g.user_id
      join public.fm_tasks t on t.id = n.task_id and t.user_id = n.user_id and t.updated_at = a.updated_at
    where n.prep_requested and n.is_action and n.done_at is null and n.archived_at is null
      and t.status = 'open' and t.completed_at is null
      and not exists (select from public.fm_task_preparations b where b.task_id = t.id and b.node_id = n.id)
    order by t.id,n.id for share of t,n
  ), valid as (
    select count(*) = jsonb_array_length(p_actions) as ok from current_actions
  ), received as (
    insert into public.fm_preparation_receipts(task_id,node_id)
      select task_id,id from current_actions where (select ok from valid)
      on conflict do nothing
  )
  select ok into saved from valid;
  return to_jsonb(saved);
exception when data_exception then
  return 'false';
end $$;
revoke all on function public.fm_mcp_received_preparations(text,jsonb) from public, anon, authenticated;
grant execute on function public.fm_mcp_received_preparations(text,jsonb) to anon, authenticated;
commit;
