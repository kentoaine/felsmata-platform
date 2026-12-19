begin;

-- 以前の接続と認可途中の依頼は、出どころや下調べを読み書きできないままにする。
alter table fm_private.oauth_requests add column prep_enabled boolean not null default false;
alter table public.fm_mcp_grants add column prep_enabled boolean not null default false;

-- 確認コードを初めて受け付けたときだけ選択を記録する。再送で許可を広げない。
create function public.fm_oauth_approve(
  p_request uuid, p_pairing_hash text, p_code_hash text, p_allow_prep boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb := public.fm_oauth_approve(p_request, p_pairing_hash, p_code_hash);
begin
  if p_allow_prep and result @> '{"status":"ok","repeat":false}' then
    update fm_private.oauth_requests set prep_enabled = true
      where id = p_request and code_hash = p_code_hash and scope = 'schedule';
  end if;
  return result;
end
$$;
revoke all on function public.fm_oauth_approve(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.fm_oauth_approve(uuid, text, text, boolean) to anon, authenticated;

create or replace function public.fm_oauth_exchange(
  p_code_hash text, p_client_id text, p_redirect_uri text, p_challenge text, p_access_hash text, p_refresh_hash text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r fm_private.oauth_requests%rowtype;
  v_grant uuid;
  v_reason text;
begin
  select * into r from fm_private.oauth_requests where code_hash = p_code_hash for update;
  if not found then
    return jsonb_build_object('error', 'invalid_grant', 'reason', 'not_found');
  end if;
  if r.grant_id is not null then
    update public.fm_mcp_grants set revoked_at = coalesce(revoked_at, now()) where id = r.grant_id;
    return jsonb_build_object('error', 'invalid_grant', 'reason', 'reused');
  end if;
  v_reason := case
    when r.code_expires_at <= now() then 'expired'
    when r.client_id is distinct from p_client_id then 'client_mismatch'
    when r.redirect_uri is distinct from p_redirect_uri then 'redirect_mismatch'
    when r.code_challenge is distinct from p_challenge then 'pkce_mismatch'
  end;
  if v_reason is not null then
    update fm_private.oauth_requests set code_expires_at = now() - interval '1 second' where id = r.id;
    return jsonb_build_object('error', 'invalid_grant', 'reason', v_reason);
  end if;
  insert into public.fm_mcp_grants (user_id, client_id, client_name, redirect_host, scope, prep_enabled)
    values (r.user_id, r.client_id, r.client_name, substring(r.redirect_uri from '^[a-z]+://([^/:?#]+)'), r.scope,
            r.scope = 'schedule' and r.prep_enabled)
    returning id into v_grant;
  update fm_private.oauth_requests set grant_id = v_grant where id = r.id;
  perform fm_private.issue_tokens(v_grant, p_access_hash, p_refresh_hash);
  return jsonb_build_object('scope', r.scope);
end
$$;

commit;
