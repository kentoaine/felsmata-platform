\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-4000-8000-000000000710'), ('00000000-0000-4000-8000-000000000711');
create function pg_temp.h(text) returns text language sql as $$ select encode(extensions.digest($1, 'sha256'), 'hex') $$;

set local role anon;
do $$ begin
  begin
    perform public.fm_mcp_issue_link('other',pg_temp.h('unowned'));
    raise exception '非認証で鍵を発行できた';
  exception when insufficient_privilege then null; end;
end $$;

set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000710';
set local request.jwt.claims = '{"is_anonymous":true}';
do $$ begin
  begin
    perform public.fm_mcp_issue_link('other',pg_temp.h('anonymous'));
    raise exception '匿名で鍵を発行できた';
  exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claims = '{"is_anonymous":false}';
do $$
declare
  client text;
  issued jsonb;
  names text[] := array['Claude Code','Codex','Grok Build','Muse','AI'];
  n integer := 0;
begin
  foreach client in array array['claude_code','codex','grok_build','muse','other'] loop
    n := n + 1;
    issued := public.fm_mcp_issue_link(client,pg_temp.h(client));
    if (issued->>'expiresAt')::timestamptz is distinct from now() + interval '15 minutes'
        or not exists (select from public.fm_mcp_grants where id = (issued->>'connectionId')::uuid
          and link_client = client and client_name = names[n] and last_used_at is null) then raise exception '発行結果が不正'; end if;
  end loop;
  if exists (select from public.fm_mcp_grants where scope like 'schedule%') then raise exception '未使用の接続が見える'; end if;
  if public.fm_mcp_issue_link('other',pg_temp.h('another')) <> '{"error":"limit"}' then raise exception '発行回数を制限しなかった'; end if;
  begin
    perform public.fm_mcp_issue_link('unknown',pg_temp.h('unknown'));
    raise exception '不明な接続先を受理した';
  exception when invalid_parameter_value then null; end;
  update public.fm_mcp_grants set revoked_at = now() where client_name = 'Muse';
end $$;

set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000711';
do $$
declare
  app record;
  issued jsonb;
begin
  if exists (select from public.fm_mcp_grants) then raise exception '別人の接続が見える'; end if;
  if public.fm_mcp_issue_link('codex',pg_temp.h('second')) ? 'error' then raise exception '別人と発行枠を共有した'; end if;
  for app in select * from (values ('claude','Claude'), ('dot','Dot'), ('grok_bot','Grok Bot')) as apps(client,label) loop
    issued := public.fm_mcp_issue_link(app.client,pg_temp.h(app.client));
    if not exists (select from public.fm_mcp_grants where id = (issued->>'connectionId')::uuid
        and link_client = app.client and client_name = app.label and scope = 'link_pending') then
      raise exception 'アプリの接続先か表示名が不正 %', app.client;
    end if;
  end loop;
end $$;
reset role;
do $$ begin
  begin
    update public.fm_mcp_grants set link_client = 'unknown' where link_client = 'dot';
    raise exception '未知の種類を制約が拒まなかった';
  exception when check_violation then null; end;
end $$;
update fm_private.mcp_tokens set expires_at = now() where token_hash = pg_temp.h('other');
insert into public.fm_mcp_grants (user_id,client_id,client_name,redirect_host,scope)
  values ('00000000-0000-4000-8000-000000000710','mcp_link','AI','test.invalid','link_pending');
insert into fm_private.mcp_tokens (token_hash,grant_id,kind,expires_at)
  select pg_temp.h('non-link'),id,'access',now()+interval '1 hour'
    from public.fm_mcp_grants where client_id='mcp_link' and link_client is null;

set local role anon;
do $$ begin
  if public.fm_mcp_auth(pg_temp.h('other')) or public.fm_mcp_auth(pg_temp.h('muse')) or public.fm_mcp_auth(pg_temp.h('non-link'))
    or public.fm_mcp_auth(pg_temp.h('missing')) then raise exception '期限切れ、取り消し、未知のいずれかの鍵が通った'; end if;
  if not public.fm_mcp_auth(pg_temp.h('codex')) or not public.fm_mcp_auth(pg_temp.h('codex')) then
    raise exception '有効化か再利用ができない';
  end if;
  perform public.fm_mcp_tasks(pg_temp.h('codex'));
end $$;
reset role;
do $$ begin
  if not exists (select from fm_private.mcp_tokens where token_hash = pg_temp.h('codex') and expires_at = 'infinity')
    then raise exception '有効化後も期限が残った'; end if;
end $$;
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-4000-8000-000000000710';
do $$ begin
  if (select count(*) from public.fm_mcp_grants where scope like 'schedule%' and revoked_at is null) <> 1 or
     not exists (select from public.fm_mcp_grants where client_name = 'Codex' and scope = 'schedule context'
       and last_used_at is not null) then raise exception '有効な接続の一覧が不正'; end if;
  update public.fm_mcp_grants set revoked_at = now() where client_name = 'Codex';
end $$;
set local role anon;
do $$ begin
  if public.fm_mcp_auth(pg_temp.h('codex')) then raise exception '取り消した鍵が通った'; end if;
end $$;
rollback;
