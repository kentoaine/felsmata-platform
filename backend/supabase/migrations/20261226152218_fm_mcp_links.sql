begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_mcp_grants add column link_client text
  check (link_client in ('claude_code','codex','grok_build','muse','other'));

create function public.fm_mcp_issue_link(p_client text, p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  label text := case p_client when 'claude_code' then 'Claude Code' when 'codex' then 'Codex'
    when 'grok_build' then 'Grok Build' when 'muse' then 'Muse' when 'other' then 'AI' end;
  connection_id uuid;
  deadline timestamptz;
begin
  if owner_id is null or (auth.jwt()->>'is_anonymous')::boolean then
    raise insufficient_privilege;
  end if;
  if label is null or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
    raise invalid_parameter_value;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fm_mcp_link:' || owner_id::text, 0));
  if (select count(*) from public.fm_mcp_grants
      where user_id = owner_id and link_client is not null and created_at > now() - interval '15 minutes') >= 5 then
    return '{"error":"limit"}';
  end if;

  insert into public.fm_mcp_grants (user_id, client_id, client_name, redirect_host, scope, link_client)
    values (owner_id, 'mcp_link', label, 'MCP', 'link_pending', p_client)
    returning id, created_at + interval '15 minutes' into connection_id, deadline;
  insert into fm_private.mcp_tokens (token_hash, grant_id, kind, expires_at)
    values (p_token_hash, connection_id, 'access', deadline);
  return jsonb_build_object('connectionId', connection_id, 'expiresAt', deadline);
end $$;

revoke all on function public.fm_mcp_issue_link(text,text) from public, anon, authenticated;
grant execute on function public.fm_mcp_issue_link(text,text) to authenticated;

create or replace function public.fm_mcp_auth(p_token_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.fm_mcp_grants g set scope = 'schedule context', last_used_at = clock_timestamp()
    from fm_private.mcp_tokens t
    where t.token_hash = p_token_hash and t.grant_id = g.id and t.kind = 'access'
      and g.scope = 'link_pending' and g.link_client is not null and g.revoked_at is null
      and t.expires_at > clock_timestamp();
  if found then
    update fm_private.mcp_tokens set expires_at = 'infinity' where token_hash = p_token_hash;
    return true;
  end if;
  perform fm_private.mcp_grant(p_token_hash);
  return true;
exception when invalid_authorization_specification then
  return false;
end $$;

commit;
