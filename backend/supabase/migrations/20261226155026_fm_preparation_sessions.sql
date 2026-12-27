begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

create function fm_private.preparation_session_ok(p jsonb) returns boolean
language sql immutable strict set search_path = '' as $$
  select case when jsonb_typeof(p) <> 'object' then false else (
    p - array['title','url','command'] = '{}' and p ?| array['url','command']
    and jsonb_typeof(p->'title') = 'string' and fm_private.context_text_ok(p->>'title',60)
    and (not p ? 'url' or (
      jsonb_typeof(p->'url') = 'string' and char_length(p->>'url') between 1 and 2048
      and (fm_private.mcp_url_ok(p->>'url')
        or p->>'url' ~ '^(claude://code/|codex://threads/)[A-Za-z0-9][A-Za-z0-9._-]*$')
      and p->>'url' !~* '([?&#](access_token|token|api_key|key|auth|sig|code)=|(^|[^a-z0-9])fm[arc]_)'))
    and (not p ? 'command' or (
      jsonb_typeof(p->'command') = 'string' and char_length(p->>'command') between 1 and 200
      and p->>'command' ~ '^(claude --resume|codex resume|grok --resume|muse resume) [A-Za-z0-9][A-Za-z0-9._-]*$'
      and p->>'command' !~* ' (fm[arc]_|sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|sb_secret_|sbp_|whsec_|pk_live_)'))
  ) is true end
$$;

revoke all on function fm_private.preparation_session_ok(jsonb) from public, anon, authenticated, service_role;

alter table public.fm_task_preparations add column session jsonb check (fm_private.preparation_session_ok(session));

create function public.fm_mcp_attach_preparation(
  p_token_hash text, p_task uuid, p_action uuid, p_summary text, p_links text[], p_expected_updated_at timestamptz, p_session jsonb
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
  insert into public.fm_task_preparations as saved(task_id, node_id, summary, links, accepted_task_version, session)
    values (p_task, p_action, p_summary, p_links, p_expected_updated_at, p_session)
    on conflict (task_id, node_id) do update set summary = excluded.summary, links = excluded.links,
      session = excluded.session, updated_at = excluded.updated_at
      where p_expected_updated_at is null and saved.accepted_task_version is null and not requested;
  if not found then return '{"status":"stale"}'; end if;
  insert into fm_private.mcp_writes(user_id, action) values (g.user_id, 'preparation');
  return '{"status":"saved"}';
exception when integrity_constraint_violation then
  return '{"status":"invalid"}';
end $$;

create or replace function public.fm_mcp_attach_preparation(
  p_token_hash text, p_task uuid, p_action uuid, p_summary text, p_links text[], p_expected_updated_at timestamptz
) returns jsonb language sql security invoker set search_path = '' as $$
  select public.fm_mcp_attach_preparation(p_token_hash,p_task,p_action,p_summary,p_links,p_expected_updated_at,null)
$$;

revoke all on function public.fm_mcp_attach_preparation(text,uuid,uuid,text,text[],timestamptz,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.fm_mcp_attach_preparation(text,uuid,uuid,text,text[],timestamptz,jsonb) to anon, authenticated;
commit;
