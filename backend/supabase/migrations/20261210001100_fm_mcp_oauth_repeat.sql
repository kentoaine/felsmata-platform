create or replace function public.fm_oauth_request(p_request uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('client_name', r.client_name, 'redirect_uri', r.redirect_uri,
                            'remaining', greatest(0, 5 - r.attempts))
  from fm_private.oauth_requests r where r.id = p_request and r.expires_at > now();
$$;

create or replace function public.fm_oauth_approve(p_request uuid, p_pairing_hash text, p_code_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r fm_private.oauth_requests%rowtype;
  v_user uuid;
begin
  select * into r from fm_private.oauth_requests where id = p_request for update;
  if not found or r.expires_at <= now() then
    return jsonb_build_object('status', 'expired');
  end if;
  if r.attempts >= 5 then
    if r.code_hash is not null then
      return jsonb_build_object('status', 'expired');
    end if;
    return jsonb_build_object('status', 'locked', 'client_name', r.client_name);
  end if;
  update fm_private.oauth_requests set attempts = attempts + 1 where id = r.id;

  if r.code_hash is not null then
    if r.code_hash is distinct from p_code_hash then
      return jsonb_build_object('status', 'expired');
    end if;
    if r.grant_id is not null then
      if exists (select 1 from public.fm_mcp_grants where id = r.grant_id and revoked_at is null) then
        return jsonb_build_object('status', 'connected', 'client_name', r.client_name);
      end if;
      return jsonb_build_object('status', 'expired');
    end if;
    if r.code_expires_at <= now() then
      return jsonb_build_object('status', 'expired');
    end if;
  else
    delete from fm_private.mcp_pairing where code_hash = p_pairing_hash and expires_at > now()
      returning user_id into v_user;
    if v_user is null then
      return jsonb_build_object(
        'status', case when r.attempts + 1 >= 5 then 'locked' else 'bad_code' end,
        'client_name', r.client_name, 'remaining', 4 - r.attempts);
    end if;
    update fm_private.oauth_requests
      set user_id = v_user, code_hash = p_code_hash, code_expires_at = now() + interval '2 minutes'
      where id = r.id;
  end if;
  return jsonb_build_object('status', 'ok', 'redirect_uri', r.redirect_uri, 'state', r.state,
                            'repeat', r.code_hash is not null);
end
$$;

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
  insert into public.fm_mcp_grants (user_id, client_id, client_name, redirect_host, scope)
    values (r.user_id, r.client_id, r.client_name, substring(r.redirect_uri from '^[a-z]+://([^/:?#]+)'), r.scope)
    returning id into v_grant;
  update fm_private.oauth_requests set grant_id = v_grant where id = r.id;
  perform fm_private.issue_tokens(v_grant, p_access_hash, p_refresh_hash);
  return jsonb_build_object('scope', r.scope);
end
$$;

create or replace function public.fm_oauth_refresh(
  p_refresh_hash text, p_client_id text, p_access_hash text, p_new_refresh_hash text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  t fm_private.mcp_tokens%rowtype;
  g public.fm_mcp_grants%rowtype;
begin
  select * into t from fm_private.mcp_tokens where token_hash = p_refresh_hash and kind = 'refresh' for update;
  if not found then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  select * into g from public.fm_mcp_grants where id = t.grant_id for update;
  if g.client_id is distinct from p_client_id or g.revoked_at is not null then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if t.used_at is not null then
    update public.fm_mcp_grants set revoked_at = now() where id = g.id;
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if t.expires_at <= now() then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  update fm_private.mcp_tokens set used_at = now() where token_hash = p_refresh_hash;
  perform fm_private.issue_tokens(g.id, p_access_hash, p_new_refresh_hash);
  return jsonb_build_object('scope', g.scope);
end
$$;
