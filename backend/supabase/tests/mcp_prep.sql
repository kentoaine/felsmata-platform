\set ON_ERROR_STOP on
begin;

insert into auth.users values (md5('prep-owner')::uuid), (md5('prep-other')::uuid);
create function pg_temp.h(text) returns text language sql as $$ select encode(sha256(convert_to($1,'UTF8')), 'hex') $$;

do $$
declare
  owner_id uuid := md5('prep-owner')::uuid;
  redirect text := 'https://agent.example.invalid/callback';
  req uuid;
  res jsonb;
  client text;
begin
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  foreach client in array array['old', 'basic', 'enabled'] loop
    set local role authenticated;
    perform public.fm_mcp_pairing_offer(pg_temp.h(client));
    set local role anon;
    req := public.fm_oauth_begin(client, '下調べの確認', redirect, repeat('a',43), null, 'schedule');
    perform public.fm_oauth_approve(req, pg_temp.h('wrong'), pg_temp.h('code-' || client), true);
    res := case when client = 'old' then public.fm_oauth_approve(req, pg_temp.h(client), pg_temp.h('code-' || client))
                else public.fm_oauth_approve(req, pg_temp.h(client), pg_temp.h('code-' || client), client = 'enabled') end;
    if not res @> '{"status":"ok","repeat":false}' then raise exception '認可に失敗した'; end if;
    res := public.fm_oauth_approve(req, pg_temp.h(client), pg_temp.h('code-' || client), client <> 'enabled');
    if not res @> '{"status":"ok","repeat":true}' then raise exception '認可の再送に失敗した'; end if;
    res := public.fm_oauth_exchange(pg_temp.h('code-' || client), client, redirect, repeat('a',43),
                                   pg_temp.h('access-' || client), pg_temp.h('refresh-' || client));
    if res->>'scope' is distinct from 'schedule' then raise exception 'トークンを発行できない'; end if;
    res := public.fm_oauth_refresh(pg_temp.h('refresh-' || client), client, pg_temp.h(client), pg_temp.h('next-' || client));
    if res->>'scope' is distinct from 'schedule' then raise exception '接続を更新できない'; end if;
    set local role authenticated;
    if (select prep_enabled from public.fm_mcp_grants where client_id = client) is distinct from (client = 'enabled')
      then raise exception '再送・更新で下調べの許可が変わった'; end if;
  end loop;
  begin
    update public.fm_mcp_grants set prep_enabled = true where client_id = 'old';
    raise exception '直接の更新で権限を増やせた';
  exception when insufficient_privilege then null; end;
  reset role;
end
$$;

rollback;
