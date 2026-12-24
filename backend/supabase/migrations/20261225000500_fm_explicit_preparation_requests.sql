begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_task_nodes add column prep_original_assist text
  check (prep_original_assist is null or (is_action and prep_original_assist in ('unset','none','prep')));
alter table public.fm_task_preparations add column accepted_task_version timestamptz;
create index fm_requested_actions on public.fm_task_nodes(user_id, task_id)
  where prep_requested and is_action and done_at is null and archived_at is null;

create function fm_private.guard_preparation_request() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('anon','authenticated') or auth.uid() is distinct from new.user_id
    or (auth.jwt()->>'is_anonymous')::boolean then raise insufficient_privilege; end if;
  return new;
end $$;
revoke all on function fm_private.guard_preparation_request() from public, anon, authenticated;
create trigger fm_insert_preparation_request before insert on public.fm_task_nodes
  for each row when (new.prep_requested or new.prep_original_assist is not null)
  execute function fm_private.guard_preparation_request();
create trigger fm_update_preparation_request before update of prep_requested, prep_original_assist on public.fm_task_nodes
  for each row when (old.prep_requested is distinct from new.prep_requested
    or old.prep_original_assist is distinct from new.prep_original_assist)
  execute function fm_private.guard_preparation_request();

create function public.fm_set_preparation_request(
  p_task_id uuid, p_node_id uuid, p_expected_updated_at timestamptz, p_requested boolean
) returns text language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  permission text;
  t public.fm_tasks%rowtype;
  n public.fm_task_nodes%rowtype;
begin
  if u is null or (auth.jwt()->>'is_anonymous')::boolean then raise insufficient_privilege; end if;
  if p_requested is null then return 'task_changed'; end if;
  if p_requested then
    permission := fm_private.preparation_access(u, null);
    if permission <> 'allowed' then return permission; end if;
  end if;
  select * into t from public.fm_tasks where id = p_task_id and user_id = u for update;
  if not found then return 'node_not_found'; end if;
  if t.status <> 'open' or t.completed_at is not null or t.updated_at is distinct from p_expected_updated_at
    then return 'task_changed'; end if;
  select * into n from public.fm_task_nodes where id = p_node_id and task_id = t.id and user_id = u
    and is_action and done_at is null and archived_at is null for update;
  if not found then return 'node_not_found'; end if;
  if exists (select from public.fm_task_preparations where task_id = t.id and node_id = n.id)
    then return 'task_changed'; end if;
  if n.prep_requested = p_requested then return 'saved'; end if;
  update public.fm_task_nodes set prep_requested = p_requested, origin = 'user',
    prep_original_assist = case when p_requested then coalesce(n.ai_assist,'unset') else coalesce(n.prep_original_assist,n.ai_assist) end,
    ai_assist = case when p_requested then 'prep' else nullif(coalesce(n.prep_original_assist,n.ai_assist),'unset') end
    where id = n.id;
  return 'saved';
end $$;
revoke all on function public.fm_set_preparation_request(uuid,uuid,timestamptz,boolean) from public, anon, authenticated;
grant execute on function public.fm_set_preparation_request(uuid,uuid,timestamptz,boolean) to authenticated;

create function public.fm_mcp_requested_preparations(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  if fm_private.preparation_access(g.user_id,g.id) <> 'allowed' then return '[]'; end if;
  return (
    with recursive branch as (
      select n.task_id, n.id, n.parent_id from public.fm_task_nodes n
      join public.fm_tasks t on t.id = n.task_id and t.user_id = n.user_id
      where n.user_id = g.user_id and n.prep_requested and n.is_action and n.done_at is null and n.archived_at is null
        and t.status = 'open' and t.completed_at is null
        and not exists (select from public.fm_task_preparations b where b.task_id = n.task_id and b.node_id = n.id)
      union
      select n.task_id, n.id, n.parent_id from branch b join public.fm_task_nodes n
        on n.id = b.parent_id and n.task_id = b.task_id and n.user_id = g.user_id and n.archived_at is null
    ), requested as (
      select t.id, t.title, t.goal, t.due_at, t.updated_at,
        jsonb_agg((to_jsonb(n) - 'ordinal') || case when n.is_action then '{"prep_requested":true}'::jsonb
          else '{}'::jsonb end order by n.ordinal) nodes
      from (select distinct task_id from branch) selected join public.fm_tasks t on t.id = selected.task_id
      cross join lateral fm_private.mcp_task_nodes(g.user_id,t.id) n
      join branch b on b.id = n.id and b.task_id = t.id
      group by t.id
    )
    select coalesce(jsonb_agg(to_jsonb(r) order by r.due_at nulls last, r.id),'[]') from requested r
  );
end $$;
revoke all on function public.fm_mcp_requested_preparations(text) from public, anon, authenticated;
grant execute on function public.fm_mcp_requested_preparations(text) to anon, authenticated;

create or replace function public.fm_mcp_attach_preparation(
  p_token_hash text, p_task uuid, p_action uuid, p_summary text, p_links text[], p_expected_updated_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  permission text;
  version_read timestamptz;
  requested boolean := false;
  needs_version boolean;
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  permission := fm_private.preparation_access(g.user_id,g.id);
  if permission = 'preparation_connection_required' then return '{"error":"insufficient_scope"}'; end if;
  select t.updated_at into version_read from public.fm_tasks t
    where t.id = p_task and t.user_id = g.user_id and t.status = 'open' and t.completed_at is null for share;
  if not found then return '{"status":"not_found"}'; end if;
  if p_action is not null then
    select n.prep_requested, n.prep_original_assist is not null into requested, needs_version
      from public.fm_task_nodes n where n.id = p_action and n.task_id = p_task and n.user_id = g.user_id
        and n.is_action and n.done_at is null and n.archived_at is null for share;
    if not found then return '{"status":"not_found"}'; end if;
    if (needs_version and p_expected_updated_at is null) or (requested and permission <> 'allowed')
      then return '{"status":"stale"}'; end if;
  end if;
  if p_expected_updated_at is not null and version_read is distinct from p_expected_updated_at
    then return '{"status":"stale"}'; end if;
  if fm_private.mcp_remaining(g.user_id, 'preparation') = 0 then return '{"status":"limit"}'; end if;
  insert into public.fm_task_preparations as saved(task_id, node_id, summary, links, accepted_task_version)
    values (p_task, p_action, p_summary, p_links, p_expected_updated_at)
    on conflict (task_id, node_id) do update set summary = excluded.summary, links = excluded.links, updated_at = excluded.updated_at
      where p_expected_updated_at is null and saved.accepted_task_version is null and not requested;
  if not found then return '{"status":"stale"}'; end if;
  insert into fm_private.mcp_writes(user_id, action) values (g.user_id, 'preparation');
  return '{"status":"saved"}';
exception when integrity_constraint_violation then
  return '{"status":"invalid"}';
end $$;
commit;
