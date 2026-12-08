-- 外部 AI（まずは Meta の Muse）が MCP で下ごしらえを回すための土台。
-- 入口を OAuth 2.1（認可コード + PKCE）に一本化し、固定の接続キー（fm_mcp_keys）はやめる。
-- コード・トークンは Worker が作り、DB にはハッシュだけを置く。秘密の表は fm_private に置き、
-- Worker（サービスキーを持たない）は security definer の関数を通してだけ触る。

-- 1. 固定の接続キーをやめる
drop function public.fm_mcp_tasks(text);
drop function public.fm_mcp_condition(text);
drop function public.fm_mcp_add_task(text, text, timestamptz);
drop function public.fm_mcp_prep_requests(text, text);
drop function public.fm_mcp_prep_done(text, uuid, text);
drop function fm_private.mcp_user(text);
drop table public.fm_mcp_keys;

-- 2. 接続（本人が iPhone で一覧を見て、取り消す）
create table public.fm_mcp_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null check (char_length(client_id) between 1 and 500),
  client_name text not null check (char_length(client_name) between 1 and 80),
  redirect_host text not null check (char_length(redirect_host) between 1 and 253),
  scope text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index fm_mcp_grants_user on public.fm_mcp_grants (user_id, created_at desc);
alter table public.fm_mcp_grants enable row level security;
revoke all on public.fm_mcp_grants from anon, authenticated;
grant select on public.fm_mcp_grants to authenticated;
grant update (revoked_at) on public.fm_mcp_grants to authenticated;
create policy fm_mcp_grants_read on public.fm_mcp_grants for select to authenticated
  using (user_id = (select auth.uid()));
create policy fm_mcp_grants_revoke on public.fm_mcp_grants for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and revoked_at is not null);

-- 3. 認可サーバーの秘密（本人にも見せない）
create table fm_private.oauth_clients (
  client_id text primary key check (char_length(client_id) between 1 and 100),
  client_name text not null check (char_length(client_name) between 1 and 80),
  redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 5),
  created_at timestamptz not null default now()
);

create table fm_private.mcp_pairing (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code_hash text not null unique,
  expires_at timestamptz not null
);

create table fm_private.oauth_requests (
  id uuid primary key default gen_random_uuid(),
  client_id text not null check (char_length(client_id) between 1 and 500),
  client_name text not null check (char_length(client_name) between 1 and 80),
  redirect_uri text not null check (char_length(redirect_uri) between 1 and 500),
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  state text check (char_length(state) <= 1024),
  scope text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  attempts int not null default 0,
  user_id uuid references auth.users (id) on delete cascade,
  code_hash text unique,
  code_expires_at timestamptz,
  grant_id uuid references public.fm_mcp_grants (id) on delete cascade
);

create table fm_private.mcp_tokens (
  token_hash text primary key,
  grant_id uuid not null references public.fm_mcp_grants (id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index mcp_tokens_grant on fm_private.mcp_tokens (grant_id);

-- 4. 下ごしらえの依頼に、その回の一歩・長期の記憶・返ってきた結果を分けて持たせる
create function public.fm_prep_links_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p) <> 'array' then false
    when jsonb_array_length(p) > 5 then false
    else not exists (
      select 1 from jsonb_array_elements(p) e
      where jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'url') is distinct from 'string'
        or jsonb_typeof(e -> 'title') is distinct from 'string'
        or (e ->> 'url') !~ '^https://[^[:space:][:cntrl:]]+$'
        or char_length(e ->> 'url') > 500 or char_length(e ->> 'title') > 80
    ) end
$$;

create function public.fm_prep_memories_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p) <> 'array' then false
    when jsonb_array_length(p) > 3 then false
    else not exists (
      select 1 from jsonb_array_elements(p) e
      where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > 400
    ) end
$$;

alter table public.fm_prep_requests
  drop constraint fm_prep_requests_status_check,
  add constraint fm_prep_requests_status_check check (status in ('pending', 'claimed', 'done', 'expired')),
  add column step_title text not null default '' check (char_length(step_title) <= 120),
  add column minutes int not null default 25 check (minutes between 1 and 25),
  add column memories jsonb not null default '[]'::jsonb check (public.fm_prep_memories_ok(memories)),
  add column claimed_grant uuid references public.fm_mcp_grants (id) on delete set null,
  add column claimed_at timestamptz,
  add column result_links jsonb not null default '[]'::jsonb check (public.fm_prep_links_ok(result_links)),
  add column result_next_step text check (char_length(result_next_step) <= 120),
  add column completed_at timestamptz,
  add constraint fm_prep_requests_result_length check (char_length(result) <= 800) not valid;

-- 5. iPhone アプリ（本人のトークン）から呼ぶもの

-- 確認コードは1人1つ。出し直すと前のコードは使えなくなる。
create function public.fm_mcp_pairing_offer(p_code_hash text) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_expires timestamptz := now() + interval '10 minutes';
begin
  if v_user is null then
    raise exception 'sign-in required' using errcode = '28000';
  end if;
  if p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid code hash' using errcode = '22023';
  end if;
  insert into fm_private.mcp_pairing (user_id, code_hash, expires_at) values (v_user, p_code_hash, v_expires)
    on conflict (user_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at;
  return v_expires;
end
$$;

-- 計画を立て直すたびに、これから始まる集中ごとの依頼を置き直す。外れた未着手の依頼は期限切れにする。
create function public.fm_queue_prep_requests(p_now timestamptz, p_until timestamptz, p_requests jsonb)
returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  v_count integer;
begin
  insert into public.fm_prep_requests as r (task_id, starts_at, instructions, step_title, minutes, memories)
    select x.task_id, x.starts_at, x.instructions, x.step_title, x.minutes, coalesce(x.memories, '[]'::jsonb)
    from jsonb_to_recordset(p_requests)
      as x(task_id uuid, starts_at timestamptz, instructions text, step_title text, minutes int, memories jsonb)
    join public.fm_tasks t on t.id = x.task_id
  on conflict (task_id, starts_at) do update set
    instructions = excluded.instructions, step_title = excluded.step_title,
    minutes = excluded.minutes, memories = excluded.memories, status = 'pending'
    where r.status in ('pending', 'expired');
  get diagnostics v_count = row_count;
  update public.fm_prep_requests r set status = 'expired'
    where r.status = 'pending' and r.starts_at >= p_now and r.starts_at < p_until
      and not exists (
        select 1 from jsonb_to_recordset(p_requests) as x(task_id uuid, starts_at timestamptz)
        where x.task_id = r.task_id and x.starts_at = r.starts_at
      );
  return v_count;
end
$$;

-- 6. 認可サーバー（Worker が公開キーで呼ぶ）

create function public.fm_oauth_register_client(p_client_id text, p_client_name text, p_redirect_uris text[])
returns void
language sql security definer set search_path = '' as $$
  insert into fm_private.oauth_clients (client_id, client_name, redirect_uris)
    values (p_client_id, p_client_name, p_redirect_uris);
$$;

create function public.fm_oauth_client(p_client_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('client_name', c.client_name, 'redirect_uris', to_jsonb(c.redirect_uris))
  from fm_private.oauth_clients c where c.client_id = p_client_id;
$$;

create function public.fm_oauth_begin(
  p_client_id text, p_client_name text, p_redirect_uri text, p_challenge text, p_state text, p_scope text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  delete from fm_private.oauth_requests where expires_at < now() - interval '1 day';
  delete from fm_private.mcp_pairing where expires_at < now();
  insert into fm_private.oauth_requests (client_id, client_name, redirect_uri, code_challenge, state, scope)
    values (p_client_id, p_client_name, p_redirect_uri, p_challenge, p_state, p_scope)
    returning id into v_id;
  return v_id;
end
$$;

create function public.fm_oauth_request(p_request uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('client_name', r.client_name, 'redirect_uri', r.redirect_uri,
                            'remaining', greatest(0, 5 - r.attempts))
  from fm_private.oauth_requests r
  where r.id = p_request and r.expires_at > now() and r.code_hash is null;
$$;

-- 確認コードで本人に結びつける。1つの認可要求で試せるのは5回まで。間違いも回数として残す。
create function public.fm_oauth_approve(p_request uuid, p_pairing_hash text, p_code_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r fm_private.oauth_requests%rowtype;
  v_user uuid;
begin
  select * into r from fm_private.oauth_requests where id = p_request for update;
  if not found or r.expires_at <= now() or r.code_hash is not null then
    return jsonb_build_object('status', 'expired');
  end if;
  if r.attempts >= 5 then
    return jsonb_build_object('status', 'locked', 'client_name', r.client_name);
  end if;
  update fm_private.oauth_requests set attempts = attempts + 1 where id = r.id;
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
  return jsonb_build_object('status', 'ok', 'redirect_uri', r.redirect_uri, 'state', r.state);
end
$$;

create function public.fm_oauth_deny(p_request uuid) returns jsonb
language sql security definer set search_path = '' as $$
  delete from fm_private.oauth_requests r
    where r.id = p_request and r.code_hash is null and r.expires_at > now()
    returning jsonb_build_object('redirect_uri', r.redirect_uri, 'state', r.state);
$$;

create function fm_private.issue_tokens(p_grant uuid, p_access_hash text, p_refresh_hash text) returns void
language sql security definer set search_path = '' as $$
  delete from fm_private.mcp_tokens where grant_id = p_grant and expires_at < now();
  insert into fm_private.mcp_tokens (token_hash, grant_id, kind, expires_at) values
    (p_access_hash, p_grant, 'access', now() + interval '1 hour'),
    (p_refresh_hash, p_grant, 'refresh', now() + interval '60 days');
$$;

-- 認可コードは1回きり。2回目が来たら、そのコードから出した接続ごと取り消す。
create function public.fm_oauth_exchange(
  p_code_hash text, p_client_id text, p_redirect_uri text, p_challenge text, p_access_hash text, p_refresh_hash text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r fm_private.oauth_requests%rowtype;
  v_grant uuid;
begin
  select * into r from fm_private.oauth_requests where code_hash = p_code_hash for update;
  if not found then
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if r.grant_id is not null then
    update public.fm_mcp_grants set revoked_at = coalesce(revoked_at, now()) where id = r.grant_id;
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  if r.code_expires_at <= now() or r.client_id <> p_client_id or r.redirect_uri <> p_redirect_uri
     or r.code_challenge <> p_challenge then
    update fm_private.oauth_requests set code_expires_at = now() - interval '1 second' where id = r.id;
    return jsonb_build_object('error', 'invalid_grant');
  end if;
  insert into public.fm_mcp_grants (user_id, client_id, client_name, redirect_host, scope)
    values (r.user_id, r.client_id, r.client_name, substring(r.redirect_uri from '^[a-z]+://([^/:?#]+)'), r.scope)
    returning id into v_grant;
  update fm_private.oauth_requests set grant_id = v_grant where id = r.id;
  perform fm_private.issue_tokens(v_grant, p_access_hash, p_refresh_hash);
  return jsonb_build_object('scope', r.scope);
end
$$;

-- 更新トークンは使うたびに入れ替える。使い終えたものが再び来たら、盗まれたとみなして接続を取り消す。
create function public.fm_oauth_refresh(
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
  if g.client_id <> p_client_id or g.revoked_at is not null then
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

-- RFC 7009。どちらのトークンが来ても、その接続ごと取り消す。知らないトークンでも成功として扱う。
create function public.fm_oauth_revoke(p_token_hash text) returns void
language sql security definer set search_path = '' as $$
  update public.fm_mcp_grants g set revoked_at = coalesce(g.revoked_at, now())
    from fm_private.mcp_tokens t where t.token_hash = p_token_hash and t.grant_id = g.id;
$$;

-- 7. MCP の道具（Worker が公開キーで、アクセストークンのハッシュを添えて呼ぶ）

create function fm_private.mcp_grant(p_token_hash text) returns public.fm_mcp_grants
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype;
begin
  select gr.* into g
    from fm_private.mcp_tokens t join public.fm_mcp_grants gr on gr.id = t.grant_id
    where t.token_hash = p_token_hash and t.kind = 'access' and t.expires_at > now() and gr.revoked_at is null;
  if not found then
    raise exception 'invalid mcp token' using errcode = '28000';
  end if;
  if g.last_used_at is null or g.last_used_at < now() - interval '1 minute' then
    update public.fm_mcp_grants set last_used_at = now() where id = g.id;
  end if;
  return g;
end
$$;

-- 時間切れの片付け。始まった依頼は期限切れ、引き受けて30分返らない依頼は未着手に戻す。
create function fm_private.prep_sweep(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  update public.fm_prep_requests set status = 'expired'
    where user_id = p_user and status = 'pending' and starts_at <= now();
  update public.fm_prep_requests
    set status = case when starts_at <= now() then 'expired' else 'pending' end,
        claimed_by = null, claimed_grant = null, claimed_at = null
    where user_id = p_user and status = 'claimed' and claimed_at < now() - interval '30 minutes';
$$;

create function public.fm_mcp_auth(p_token_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform fm_private.mcp_grant(p_token_hash);
  return true;
exception when invalid_authorization_specification then
  return false;
end
$$;

create function public.fm_mcp_tasks(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', t.id, 'title', t.title, 'goal', t.goal, 'due_at', t.due_at, 'load', t.load,
      'category', c.name,
      'steps', coalesce((
        select jsonb_agg(jsonb_build_object('title', s.title, 'minutes', s.minutes, 'done', s.done_at is not null) order by s.position)
        from public.fm_task_steps s where s.task_id = t.id
      ), '[]'::jsonb)
    ) order by t.due_at nulls last)
    from public.fm_tasks t left join public.fm_categories c on c.id = t.category_id
    where t.user_id = v_user and t.status = 'open'
  ), '[]'::jsonb);
end
$$;

create function public.fm_mcp_condition(p_token_hash text, p_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return jsonb_build_object('day', p_day, 'level', (
    select d.level from public.fm_condition_daily d where d.user_id = v_user and d.day = p_day
  ));
end
$$;

create function public.fm_mcp_today(p_token_hash text, p_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
begin
  return jsonb_build_object(
    'date', p_day,
    'level', (select d.level from public.fm_condition_daily d where d.user_id = v_user and d.day = p_day),
    'blocks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'start', p.placed_at, 'minutes', s.minutes, 'task_id', t.id, 'task', t.title, 'step', s.title,
        'done', p.outcome = 'done', 'prep', r.status
      ) order by p.placed_at)
      from public.fm_placements p
      join public.fm_task_steps s on s.id = p.step_id
      join public.fm_tasks t on t.id = p.task_id
      left join public.fm_prep_requests r on r.task_id = p.task_id and r.starts_at = p.placed_at
      where p.user_id = v_user and p.plan_date = p_day and p.outcome in ('pending', 'done')
    ), '[]'::jsonb));
end
$$;

-- 外から来るタスクは Inbox の候補に限る。1日20件まで。
create function public.fm_mcp_add_task(p_token_hash text, p_title text, p_due_at timestamptz default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (fm_private.mcp_grant(p_token_hash)).user_id;
  v_id uuid;
begin
  if (select count(*) from public.fm_tasks
      where user_id = v_user and source = 'mcp' and created_at > now() - interval '1 day') >= 20 then
    raise exception 'too many mcp tasks' using errcode = '54000';
  end if;
  insert into public.fm_tasks (user_id, title, due_at, status, source)
    values (v_user, p_title, p_due_at, 'inbox', 'mcp') returning id into v_id;
  return v_id;
end
$$;

create function public.fm_mcp_prep_claim(p_token_hash text, p_agent text, p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  v_rows jsonb;
begin
  perform fm_private.prep_sweep(g.user_id);
  with picked as (
    select r.id from public.fm_prep_requests r
    where r.user_id = g.user_id and r.status = 'pending'
      and r.starts_at > now() and r.starts_at < now() + interval '18 hours'
    order by r.starts_at
    limit least(greatest(coalesce(p_limit, 3), 1), 10)
    for update skip locked
  ), claimed as (
    update public.fm_prep_requests r
      set status = 'claimed', claimed_by = left(p_agent, 40), claimed_grant = g.id, claimed_at = now()
      from picked where r.id = picked.id
      returning r.id, r.task_id, r.starts_at, r.minutes, r.step_title, r.memories, r.instructions, r.claimed_at
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'starts_at', c.starts_at, 'minutes', c.minutes,
    'return_by', least(c.starts_at, c.claimed_at + interval '30 minutes'),
    'task', jsonb_build_object('id', t.id, 'title', t.title, 'goal', t.goal, 'due_at', t.due_at),
    'step', c.step_title, 'about_the_person', c.memories, 'instructions', c.instructions
  ) order by c.starts_at), '[]'::jsonb) into v_rows
  from claimed c join public.fm_tasks t on t.id = c.task_id;
  return v_rows;
end
$$;

-- 引き受けた接続だけが返せる。開始から30分を過ぎて片付けられた依頼には返せない。
create function public.fm_mcp_prep_complete(
  p_token_hash text, p_id uuid, p_summary text, p_links jsonb, p_next_step text
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  g public.fm_mcp_grants%rowtype := fm_private.mcp_grant(p_token_hash);
  v_status text;
begin
  perform fm_private.prep_sweep(g.user_id);
  select status into v_status from public.fm_prep_requests
    where id = p_id and user_id = g.user_id and (status <> 'claimed' or claimed_grant = g.id) for update;
  if v_status is null then
    return 'not_found';
  end if;
  if v_status <> 'claimed' then
    return case v_status when 'done' then 'already_done' else v_status end;
  end if;
  update public.fm_prep_requests
    set status = 'done', result = p_summary, result_links = p_links,
        result_next_step = nullif(p_next_step, ''), completed_at = now()
    where id = p_id;
  return 'done';
end
$$;

revoke all on function
  public.fm_mcp_pairing_offer(text), public.fm_queue_prep_requests(timestamptz, timestamptz, jsonb),
  public.fm_oauth_register_client(text, text, text[]), public.fm_oauth_client(text),
  public.fm_oauth_begin(text, text, text, text, text, text), public.fm_oauth_request(uuid),
  public.fm_oauth_approve(uuid, text, text), public.fm_oauth_deny(uuid),
  public.fm_oauth_exchange(text, text, text, text, text, text), public.fm_oauth_refresh(text, text, text, text),
  public.fm_oauth_revoke(text), public.fm_mcp_auth(text), public.fm_mcp_tasks(text),
  public.fm_mcp_condition(text, date), public.fm_mcp_today(text, date),
  public.fm_mcp_add_task(text, text, timestamptz), public.fm_mcp_prep_claim(text, text, integer),
  public.fm_mcp_prep_complete(text, uuid, text, jsonb, text)
  from public;
revoke all on function fm_private.issue_tokens(uuid, text, text), fm_private.mcp_grant(text),
  fm_private.prep_sweep(uuid) from public;
grant execute on function public.fm_mcp_pairing_offer(text),
  public.fm_queue_prep_requests(timestamptz, timestamptz, jsonb) to authenticated;
grant execute on function
  public.fm_oauth_register_client(text, text, text[]), public.fm_oauth_client(text),
  public.fm_oauth_begin(text, text, text, text, text, text), public.fm_oauth_request(uuid),
  public.fm_oauth_approve(uuid, text, text), public.fm_oauth_deny(uuid),
  public.fm_oauth_exchange(text, text, text, text, text, text), public.fm_oauth_refresh(text, text, text, text),
  public.fm_oauth_revoke(text), public.fm_mcp_auth(text), public.fm_mcp_tasks(text),
  public.fm_mcp_condition(text, date), public.fm_mcp_today(text, date),
  public.fm_mcp_add_task(text, text, timestamptz), public.fm_mcp_prep_claim(text, text, integer),
  public.fm_mcp_prep_complete(text, uuid, text, jsonb, text)
  to anon, authenticated;
