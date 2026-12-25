begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.preparation_access(p_user uuid, p_grant uuid) returns text
language plpgsql security invoker set search_path = '' as $$
begin
  perform from public.fm_mcp_grants g where g.user_id = p_user and (p_grant is null or g.id = p_grant)
    and g.revoked_at is null and fm_private.mcp_writes_context(g) order by g.id limit 1 for share;
  if not found then return 'preparation_connection_required'; end if;
  perform from public.fm_profiles where user_id = p_user and ai_consent_version = 'ai-v2' and ai_consent_at is not null for share;
  if not found then return 'ai_consent_required'; end if;
  return 'allowed';
end $$;
revoke all on function fm_private.preparation_access(uuid,uuid) from public, anon, authenticated;

-- 一歩を選んだ依頼。本人の同じタスクの中でも、兄弟の行動や別の枝は返さない。
create function public.fm_mcp_preparation_target(p_token_hash text, p_action uuid, p_updated_since timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  return (
    with recursive selected as (
      select t.id, t.title, t.goal, t.due_at, t.updated_at, n.prep_requested
      from public.fm_tasks t join public.fm_task_nodes n on n.task_id = t.id and n.user_id = t.user_id
      where t.user_id = g.user_id and t.status = 'open' and t.completed_at is null
        and (p_updated_since is null or t.updated_at > p_updated_since)
        and n.id = p_action and n.is_action and n.done_at is null and n.archived_at is null
        and not exists (select from public.fm_task_preparations b where b.task_id = t.id and b.node_id = n.id)
    ), visible as (
      select n.* from selected t cross join lateral fm_private.mcp_task_nodes(g.user_id, t.id) n
    ), branch as (
      select * from visible where id = p_action
      union all
      select n.* from branch b join visible n on n.id = b.parent_id
    )
    select coalesce(jsonb_agg((to_jsonb(t) - 'prep_requested') || jsonb_build_object(
      'nodes', (select jsonb_agg((to_jsonb(b) - 'ordinal') ||
        case when b.id = p_action and t.prep_requested and fm_private.preparation_access(g.user_id,g.id) = 'allowed'
          then '{"prep_requested":true}'::jsonb else '{}'::jsonb end order by b.ordinal) from branch b)
    )), '[]') from selected t where exists (select from branch)
  );
end
$$;

-- 依頼時の版をもつ下準備は、読んだ後に変更されたタスクや先に届いた資料を上書きしない。
create function public.fm_mcp_attach_preparation(
  p_token_hash text, p_task uuid, p_action uuid, p_summary text, p_links text[], p_expected_updated_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  version_read timestamptz;
begin
  if fm_private.mcp_writes_context(g) is not true then return '{"error":"insufficient_scope"}'; end if;
  select t.updated_at into version_read from public.fm_tasks t
    where t.id = p_task and t.user_id = g.user_id and t.status = 'open' and t.completed_at is null for share;
  if not found then return '{"status":"not_found"}'; end if;
  if p_action is not null then
    perform 1 from public.fm_task_nodes n where n.id = p_action and n.task_id = p_task and n.user_id = g.user_id
      and n.is_action and n.done_at is null and n.archived_at is null for share;
    if not found then return '{"status":"not_found"}'; end if;
  end if;
  if p_expected_updated_at is not null and version_read is distinct from p_expected_updated_at
    then return '{"status":"stale"}'; end if;
  if fm_private.mcp_remaining(g.user_id, 'preparation') = 0 then return '{"status":"limit"}'; end if;
  insert into public.fm_task_preparations(task_id, node_id, summary, links) values (p_task, p_action, p_summary, p_links)
    on conflict (task_id, node_id) do update set summary = excluded.summary, links = excluded.links, updated_at = excluded.updated_at
      where p_expected_updated_at is null;
  if not found then return '{"status":"stale"}'; end if;
  insert into fm_private.mcp_writes(user_id, action) values (g.user_id, 'preparation');
  return '{"status":"saved"}';
exception when integrity_constraint_violation then
  return '{"status":"invalid"}';
end
$$;

create or replace function public.fm_mcp_attach_preparation(
  p_token_hash text, p_task uuid, p_action uuid, p_summary text, p_links text[]
) returns jsonb language sql security invoker set search_path = '' as $$
  select public.fm_mcp_attach_preparation(p_token_hash, p_task, p_action, p_summary, p_links, null);
$$;

revoke all on function public.fm_mcp_preparation_target(text, uuid, timestamptz),
  public.fm_mcp_attach_preparation(text, uuid, uuid, text, text[], timestamptz) from public, anon, authenticated;
grant execute on function public.fm_mcp_preparation_target(text, uuid, timestamptz),
  public.fm_mcp_attach_preparation(text, uuid, uuid, text, text[], timestamptz) to anon, authenticated;
commit;
