begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- 暮らしの候補と下準備を書けるのは、本人が context にも同意した接続だけ。以前の接続は読み取りと追加のまま使える。
create or replace function fm_private.mcp_grant(p_token_hash text) returns public.fm_mcp_grants
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype;
begin
  select gr.* into g from fm_private.mcp_tokens t join public.fm_mcp_grants gr on gr.id = t.grant_id
    where t.token_hash = p_token_hash and t.kind = 'access' and t.expires_at > now()
      and gr.revoked_at is null and gr.scope in ('schedule', 'schedule context');
  if not found then raise exception 'invalid mcp token' using errcode = '28000'; end if;
  if g.last_used_at is null or g.last_used_at < now() - interval '1 minute' then
    update public.fm_mcp_grants set last_used_at = now() where id = g.id;
  end if;
  return g;
end
$$;

create function fm_private.mcp_writes_context(g public.fm_mcp_grants) returns boolean
language sql immutable set search_path = '' as $$ select g.scope = 'schedule context' $$;

-- 確認コードを入れ直す画面でも、同じ範囲の説明を出す。
create or replace function public.fm_oauth_request(p_request uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('client_name', r.client_name, 'redirect_uri', r.redirect_uri, 'scope', r.scope,
                            'remaining', greatest(0, 5 - r.attempts))
  from fm_private.oauth_requests r where r.id = p_request and r.expires_at > now();
$$;

revoke all on function fm_private.mcp_writes_context(public.fm_mcp_grants) from public, anon, authenticated;
commit;
