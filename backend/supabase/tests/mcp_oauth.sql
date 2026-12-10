\set ON_ERROR_STOP on
-- OAuth の一連（確認コード → 認可コード → トークン → 更新 → 取り消し）と、下ごしらえの依頼の行き来を確かめる。
create function pg_temp.h(text) returns text language sql as $$ select encode(extensions.digest($1, 'sha256'), 'hex') $$;
insert into auth.users values ('00000000-0000-0000-0000-00000000000c'), ('00000000-0000-0000-0000-00000000000d');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
do $$
declare
  task uuid;
begin
  insert into public.fm_tasks (title, goal) values ('統計のレポート', '考察を3段落') returning id into task;
  insert into public.fm_task_steps (task_id, title) values (task, '先行研究を読む');
  perform set_config('test.c_task', task::text, false);
  if public.fm_queue_prep_requests(now(), now() + interval '12 hours', jsonb_build_array(
    jsonb_build_object('task_id', task, 'starts_at', now() + interval '2 hours', 'instructions', '資料を集める',
                       'step_title', '先行研究を読む', 'minutes', 25, 'memories', '["研究テーマは睡眠ではなく統計の教育"]'::jsonb),
    jsonb_build_object('task_id', task, 'starts_at', now() + interval '4 hours', 'instructions', '資料を集める',
                       'step_title', '先行研究を読む', 'minutes', 25, 'memories', '[]'::jsonb))) <> 2
    then raise exception '依頼を2件置けなかった'; end if;
  perform public.fm_queue_prep_requests(now(), now() + interval '12 hours', jsonb_build_array(
    jsonb_build_object('task_id', task, 'starts_at', now() + interval '2 hours', 'instructions', '資料を集める',
                       'step_title', '先行研究を読む', 'minutes', 25, 'memories', '[]'::jsonb)));
  if (select status from public.fm_prep_requests where starts_at = now() + interval '4 hours') <> 'expired'
    then raise exception '計画から外れた依頼が期限切れにならなかった'; end if;
  begin
    perform public.fm_queue_prep_requests(now(), now() + interval '1 hour', jsonb_build_array(
      jsonb_build_object('task_id', task, 'starts_at', now() + interval '30 minutes', 'instructions', 'x',
                         'step_title', 'x', 'minutes', 25, 'memories', '["1","2","3","4"]'::jsonb)));
    raise exception '記憶を4件以上添えられた';
  exception when check_violation then null;
  end;
  perform public.fm_mcp_pairing_offer(pg_temp.h('OLDCODE'));
  perform public.fm_mcp_pairing_offer(pg_temp.h('PAIRC'));
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000d', false);
do $$ begin perform public.fm_mcp_pairing_offer(pg_temp.h('PAIRD')); end $$;

reset role;
set role anon;
do $$
declare
  req uuid;
  res jsonb;
  claimed jsonb;
  prep uuid;
  i int;
begin
  begin
    perform public.fm_mcp_pairing_offer(pg_temp.h('X'));
    raise exception 'anon が確認コードを出せた';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from fm_private.mcp_tokens;
    raise exception 'anon が秘密の表を読めた';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from public.fm_mcp_grants;
    raise exception 'anon が接続の一覧を読めた';
  exception when insufficient_privilege then null;
  end;

  perform public.fm_oauth_register_client('fmcl_test', 'Muse', array['https://muse.example/cb']);
  if public.fm_oauth_client('fmcl_test') ->> 'client_name' <> 'Muse' then raise exception '登録した相手を引けない'; end if;

  -- 出し直す前のコードは使えない。間違いは5回で締め出す。
  req := public.fm_oauth_begin('fmcl_test', 'Muse', 'https://muse.example/cb', repeat('a', 43), 'st', 'prep');
  if public.fm_oauth_approve(req, pg_temp.h('OLDCODE'), 'unused') ->> 'status' <> 'bad_code'
    then raise exception '出し直す前のコードが通った'; end if;
  for i in 1..3 loop perform public.fm_oauth_approve(req, pg_temp.h('WRONG'), 'unused'); end loop;
  res := public.fm_oauth_approve(req, pg_temp.h('WRONG'), 'unused');
  if res ->> 'status' <> 'locked' then raise exception '5回目で締め出されなかった: %', res; end if;
  if public.fm_oauth_approve(req, pg_temp.h('PAIRC'), 'unused') ->> 'status' <> 'locked'
    then raise exception '締め出した後に正しいコードが通った'; end if;

  -- 正しい流れ。確認コードは1回きり。
  req := public.fm_oauth_begin('fmcl_test', 'Muse', 'https://muse.example/cb', repeat('a', 43), 'st', 'prep');
  res := public.fm_oauth_approve(req, pg_temp.h('PAIRC'), pg_temp.h('code1'));
  if res ->> 'status' <> 'ok' or res ->> 'state' <> 'st' then raise exception '承認できなかった: %', res; end if;
  req := public.fm_oauth_begin('fmcl_test', 'Muse', 'https://muse.example/cb', repeat('a', 43), null, 'prep');
  if public.fm_oauth_approve(req, pg_temp.h('PAIRC'), pg_temp.h('code2')) ->> 'status' <> 'bad_code'
    then raise exception '確認コードを2回使えた'; end if;

  -- PKCE が合わない認可コードは、その場で使えなくなる。
  req := public.fm_oauth_begin('fmcl_test', 'Muse', 'https://muse.example/cb', repeat('b', 43), null, 'prep');
  perform public.fm_oauth_approve(req, pg_temp.h('PAIRD'), pg_temp.h('code-d'));
  res := public.fm_oauth_exchange(pg_temp.h('code-d'), 'fmcl_test', 'https://muse.example/cb', repeat('z', 43), 'x1', 'x2');
  if res is distinct from '{"error":"invalid_grant","reason":"pkce_mismatch"}'::jsonb
    then raise exception 'PKCE の不一致が伝わらなかった'; end if;
  if public.fm_oauth_approve(req, pg_temp.h('PAIRD'), pg_temp.h('code-d')) ->> 'status' is distinct from 'expired'
    then raise exception 'PKCE の不一致の後で再承認できた'; end if;
  res := public.fm_oauth_exchange(pg_temp.h('code-d'), 'fmcl_test', 'https://muse.example/cb', repeat('b', 43), 'x1', 'x2');
  if res is distinct from '{"error":"invalid_grant","reason":"expired"}'::jsonb
    then raise exception 'PKCE の不一致の後で認可コードが使えた'; end if;

  if public.fm_oauth_exchange(pg_temp.h('code1'), 'other', 'https://muse.example/cb', repeat('a', 43), 'y1', 'y2')
      is distinct from '{"error":"invalid_grant","reason":"client_mismatch"}'::jsonb
    then raise exception '別のクライアントが認可コードを使えた'; end if;
  req := public.fm_oauth_begin('fmcl_test', 'Muse', 'https://muse.example/cb', repeat('a', 43), null, 'prep');
  perform set_config('test.req', req::text, false);
end
$$;

reset role;
-- 他人のクライアントで失敗した認可コードは無効になったので、新しく出し直してから進める。
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
set role authenticated;
do $$ begin perform public.fm_mcp_pairing_offer(pg_temp.h('PAIRC2')); end $$;
reset role;
set role anon;
do $$
declare
  res jsonb;
  claimed jsonb;
  prep uuid;
begin
  res := public.fm_oauth_approve(current_setting('test.req')::uuid, pg_temp.h('PAIRC2'), pg_temp.h('code3'));
  if res ->> 'status' <> 'ok' then raise exception '再承認できなかった: %', res; end if;
  res := public.fm_oauth_exchange(pg_temp.h('code3'), 'fmcl_test', 'https://muse.example/cb', repeat('a', 43),
                                  pg_temp.h('access1'), pg_temp.h('refresh1'));
  if res ->> 'scope' <> 'prep' then raise exception 'トークンを出せなかった: %', res; end if;
  res := public.fm_oauth_approve(current_setting('test.req')::uuid, pg_temp.h('PAIRC2'), pg_temp.h('code3'));
  if res is distinct from '{"status":"connected","client_name":"Muse"}'::jsonb
    then raise exception '交換済みの依頼で接続元を確認できなかった'; end if;
  if not public.fm_mcp_auth(pg_temp.h('access1')) or public.fm_mcp_auth(pg_temp.h('refresh1'))
    then raise exception 'アクセストークンと更新トークンの区別が違う'; end if;

  -- 下ごしらえ: 受け取る → 返す
  claimed := public.fm_mcp_prep_claim(pg_temp.h('access1'), 'muse', 5);
  if jsonb_array_length(claimed) <> 1 or claimed -> 0 -> 'task' ->> 'title' <> '統計のレポート'
    or claimed -> 0 ->> 'step' <> '先行研究を読む' or claimed -> 0 ? 'level'
    then raise exception '受け取った依頼が違う: %', claimed; end if;
  if jsonb_array_length(public.fm_mcp_prep_claim(pg_temp.h('access1'), 'muse', 5)) <> 0
    then raise exception '同じ依頼を2回受け取れた'; end if;
  prep := (claimed -> 0 ->> 'id')::uuid;
  begin
    perform public.fm_mcp_prep_complete(pg_temp.h('access1'), prep, '要点', '[{"title":"x","url":"javascript:alert(1)"}]', '');
    raise exception 'https 以外のリンクを保存できた';
  exception when check_violation then null;
  end;
  if public.fm_mcp_prep_complete(pg_temp.h('access1'), prep, '要点は3つ',
       '[{"title":"講義資料","url":"https://example.ac.jp/a.pdf"}]', '表を1つ作る') <> 'done'
    then raise exception '結果を返せなかった'; end if;
  if public.fm_mcp_prep_complete(pg_temp.h('access1'), prep, '上書き', '[]', '') <> 'already_done'
    then raise exception '返した結果を上書きできた'; end if;

  -- 更新トークンは入れ替わり、古いものが再び来たら接続ごと止まる。
  res := public.fm_oauth_refresh(pg_temp.h('refresh1'), null, pg_temp.h('access2'), pg_temp.h('refresh2'));
  if res is distinct from '{"error":"invalid_grant"}'::jsonb
    then raise exception 'client_id が NULL の更新を invalid_grant で拒否できなかった'; end if;
  res := public.fm_oauth_refresh(pg_temp.h('refresh1'), 'fmcl_test', pg_temp.h('access2'), pg_temp.h('refresh2'));
  if res is distinct from '{"scope":"prep"}'::jsonb
    then raise exception 'NULL を拒否した後に同じ更新トークンを使えなかった'; end if;
  if not public.fm_mcp_auth(pg_temp.h('access2')) then raise exception '新しいアクセストークンが使えない'; end if;
  if public.fm_oauth_refresh(pg_temp.h('refresh1'), 'fmcl_test', pg_temp.h('access3'), pg_temp.h('refresh3')) ->> 'error' <> 'invalid_grant'
    then raise exception '使い終えた更新トークンが通った'; end if;
  if public.fm_mcp_auth(pg_temp.h('access2')) then raise exception '更新トークンの再利用で接続が止まらなかった'; end if;

  -- 認可コードの再利用でも接続ごと止まる。
  if public.fm_oauth_exchange(pg_temp.h('code3'), 'fmcl_test', 'https://muse.example/cb', repeat('a', 43), 'z1', 'z2')
      is distinct from '{"error":"invalid_grant","reason":"reused"}'::jsonb
    then raise exception '認可コードを2回使えた'; end if;
  res := public.fm_oauth_approve(current_setting('test.req')::uuid, pg_temp.h('PAIRC2'), pg_temp.h('code3'));
  if res is distinct from '{"status":"expired"}'::jsonb
    then raise exception '取り消した接続に戻れた'; end if;
end
$$;

reset role;
-- 時間切れ: 引き受けて30分返らない依頼は未着手に戻り、始まった依頼は期限切れになる。
insert into fm_private.mcp_tokens (token_hash, grant_id, kind, expires_at)
  select pg_temp.h('access-live'), id, 'access', now() + interval '1 hour' from public.fm_mcp_grants
  where user_id = '00000000-0000-0000-0000-00000000000c';
update public.fm_mcp_grants set revoked_at = null where user_id = '00000000-0000-0000-0000-00000000000c';
insert into public.fm_prep_requests (user_id, task_id, starts_at, instructions, status, claimed_at, claimed_by)
  select user_id, id, now() + interval '3 hours', '古い依頼', 'claimed', now() - interval '31 minutes', 'muse'
  from public.fm_tasks where title = '統計のレポート';
insert into public.fm_prep_requests (user_id, task_id, starts_at, instructions)
  select user_id, id, now() - interval '1 minute', '始まった依頼' from public.fm_tasks where title = '統計のレポート';
set role anon;
do $$
declare
  claimed jsonb;
begin
  claimed := public.fm_mcp_prep_claim(pg_temp.h('access-live'), 'muse', 5);
  if jsonb_array_length(claimed) <> 1 or claimed -> 0 ->> 'instructions' <> '古い依頼'
    then raise exception '時間切れの依頼が未着手に戻らなかった: %', claimed; end if;
end
$$;
reset role;
do $$
begin
  if (select status from public.fm_prep_requests where instructions = '始まった依頼') <> 'expired'
    then raise exception '始まった依頼が期限切れにならなかった'; end if;
end
$$;

-- 接続の一覧と取り消し: 本人だけが見えて、取り消しだけができる。
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000d', false);
do $$
begin
  if exists (select 1 from public.fm_mcp_grants) then raise exception 'D に C の接続が見えている'; end if;
  update public.fm_mcp_grants set revoked_at = now();
end
$$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
do $$
begin
  if (select count(*) from public.fm_mcp_grants where revoked_at is null) <> 1 then raise exception 'D が C の接続を取り消せた'; end if;
  begin
    update public.fm_mcp_grants set client_name = '偽物';
    raise exception '接続の名前を書き換えられた';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.fm_mcp_grants set revoked_at = null;
    raise exception '取り消しを元に戻せた';
  exception when check_violation or insufficient_privilege then null;
  end;
  update public.fm_mcp_grants set revoked_at = now();
end
$$;
reset role;
set role anon;
do $$
begin
  if public.fm_mcp_auth(pg_temp.h('access-live')) then raise exception '取り消した接続のトークンが通った'; end if;
end
$$;
reset role;
do $$
declare
  req uuid;
  pairing_hash text := pg_temp.h(gen_random_uuid()::text);
  approved_hash text := pg_temp.h(gen_random_uuid()::text);
  original_expiry timestamptz := now() + interval '1 minute';
  past_expiry timestamptz := now() - interval '1 second';
  callback text := 'https://client.example/callback';
  res jsonb;
begin
  set local role authenticated;
  perform public.fm_mcp_pairing_offer(pairing_hash);
  req := public.fm_oauth_begin('fmcl_test', 'Client', callback, repeat('a', 43), null, 'prep');
  if public.fm_oauth_request(req) ->> 'remaining' is distinct from '5' then raise exception '初回の依頼が読めない'; end if;
  res := public.fm_oauth_approve(req, pairing_hash, approved_hash);
  if res is distinct from jsonb_build_object('status', 'ok', 'state', null, 'redirect_uri', callback, 'repeat', false)
    then raise exception '初回の承認結果が違う'; end if;

  reset role;
  update fm_private.oauth_requests set code_expires_at = original_expiry where id = req;
  set local role anon;
  if public.fm_oauth_request(req) ->> 'remaining' is distinct from '4' then raise exception '承認済みの依頼が読めない'; end if;
  res := public.fm_oauth_approve(req, pairing_hash, approved_hash);
  if res is distinct from jsonb_build_object('status', 'ok', 'state', null, 'redirect_uri', callback, 'repeat', true)
    then raise exception '同じ承認結果を取り直せなかった'; end if;
  reset role;
  if not exists (select from fm_private.oauth_requests where id = req and attempts = 2
      and code_hash = approved_hash and code_expires_at = original_expiry)
    then raise exception '再送後の試行回数・ハッシュ・期限が違う'; end if;

  res := public.fm_oauth_approve(req, pairing_hash, pg_temp.h('different'));
  if res ->> 'status' is distinct from 'expired'
     or (select attempts from fm_private.oauth_requests where id = req) is distinct from 3
    then raise exception '別のハッシュでの再送を失敗として数えなかった'; end if;
  update fm_private.oauth_requests set code_expires_at = past_expiry where id = req;
  res := public.fm_oauth_approve(req, pairing_hash, approved_hash);
  if res ->> 'status' is distinct from 'expired' or not exists (select from fm_private.oauth_requests
      where id = req and code_expires_at = past_expiry and attempts = 4)
    then raise exception '再送で期限を過ぎた認可コードが復活した'; end if;
  update fm_private.oauth_requests set code_expires_at = original_expiry where id = req;
  res := public.fm_oauth_approve(req, pairing_hash, null);
  if res ->> 'status' is distinct from 'expired' or not exists (select from fm_private.oauth_requests
      where id = req and code_hash = approved_hash and attempts = 5)
    then raise exception 'ハッシュの無い再送を失敗として数えなかった'; end if;
  if public.fm_oauth_approve(req, pairing_hash, approved_hash) ->> 'status' is distinct from 'expired'
    then raise exception '承認済みの依頼で試行上限を超えた'; end if;
  update fm_private.oauth_requests set expires_at = past_expiry where id = req;
  if public.fm_oauth_request(req) is not null then raise exception '期限が切れた依頼が読めた'; end if;

  res := public.fm_oauth_exchange(approved_hash, 'fmcl_test', callback || '/other', repeat('a', 43), null, null);
  if res is distinct from '{"error":"invalid_grant","reason":"redirect_mismatch"}'::jsonb
    then raise exception '戻り先の不一致が伝わらなかった'; end if;
  res := public.fm_oauth_exchange(pg_temp.h('missing'), 'fmcl_test', callback, repeat('a', 43), null, null);
  if res is distinct from '{"error":"invalid_grant","reason":"not_found"}'::jsonb
    then raise exception '未登録の認可コードの理由が違う'; end if;
end
$$;
select 'mcp oauth ok' as result;
