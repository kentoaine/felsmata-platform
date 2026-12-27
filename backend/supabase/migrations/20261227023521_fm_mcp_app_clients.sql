-- 接続先に Claude、Dot、Grok Bot を追加し、新しく発行する接続の表示名を設定する。
-- CHECK の許可値は直接変更できないため、既存の全種類を含む制約に同じトランザクション内で付け直す。
-- 既存の行と権限は変更しない。従来の claude_code はそのまま残す。
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

alter table public.fm_mcp_grants
  drop constraint fm_mcp_grants_link_client_check,
  add constraint fm_mcp_grants_link_client_check
    check (link_client in ('claude','muse','dot','grok_bot','claude_code','codex','grok_build','other'));

create or replace function public.fm_mcp_issue_link(p_client text, p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  label text := case p_client
    when 'claude' then 'Claude' when 'dot' then 'Dot' when 'grok_bot' then 'Grok Bot'
    when 'claude_code' then 'Claude Code' when 'codex' then 'Codex'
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

commit;
