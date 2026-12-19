\set ON_ERROR_STOP on
begin;
create function pg_temp.proposal(name text, ref text default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('title', name, 'reference_hash', encode(sha256(convert_to(ref, 'UTF8')), 'hex'),
    'origin', jsonb_build_object('kind', 'mail', 'label', 'ゼミからの連絡', 'excerpt', '担当分を提出してください',
      'url', 'https://lab.example.invalid/files')))
$$;
create function pg_temp.query_item(name text, x float8) returns jsonb language sql as $$
  select jsonb_build_object('text_hash', fm_private.task_query_hash(name),
    'embedding', array[x, sqrt(1 - x*x)] || array_fill(0::float8, array[1534]))
$$;
insert into auth.users values (md5('propose-owner')::uuid), (md5('propose-other')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope)
  select md5('propose-grant-' || i)::uuid, md5('propose-owner')::uuid, 'client-' || least(i, 2),
         '候補のテスト', 'agent.example.invalid', 'schedule' from generate_series(1, 3) i;
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
  select md5('proposal-' || i), md5('propose-grant-' || i)::uuid, 'access', now() + interval '1 hour' from generate_series(1,3) i;
insert into public.fm_tasks(id,user_id,title,status) values
  (md5('proposal-existing')::uuid, md5('propose-owner')::uuid, 'ＰＤＦ　を読む', 'open'),
  (md5('proposal-done')::uuid, md5('propose-owner')::uuid, '年末の買い物', 'done'),
  (md5('proposal-private')::uuid, md5('propose-other')::uuid, '他人専用', 'open'),
  (md5('proposal-unrelated')::uuid, md5('propose-other')::uuid, '別の人の資料', 'inbox');
set local request.jwt.claim.sub = '';

do $$
declare
  token text := md5('proposal-1');
  existing uuid := md5('proposal-existing')::uuid;
  first_id uuid;
  r jsonb;
  next_id uuid;
  u uuid := md5('propose-owner')::uuid;
  first_item jsonb := pg_temp.proposal('英語のスライド', 'lesson') || '{"due_at":"2026-12-28T12:00:00+09:00"}';
begin
  set local role anon;
  begin
    perform public.fm_mcp_propose_tasks('invalid', '[]');
    raise exception '無効な接続で提案できた';
  exception when invalid_authorization_specification then null; end;
  begin
    perform public.fm_mcp_propose_tasks(token, (select jsonb_agg(first_item) from generate_series(1,11)));
    raise exception '11件を提案できた';
  exception when invalid_parameter_value then null; end;
  if public.fm_mcp_proposal_context(token, 'sarashina3-embedding', array['提出']) is not null
    then raise exception 'AI 未同意で埋め込み対象を取得できた'; end if;
  r := public.fm_mcp_propose_tasks(token, jsonb_build_array(
    first_item, pg_temp.proposal('英語プレゼンの資料'), pg_temp.proposal('別の題名', 'lesson'),
    pg_temp.proposal('Pdfを 読む。', 'read'), null,
    jsonb_set(first_item, '{origin,url}', '"http://lab.example.invalid"'),
    pg_temp.proposal('日付の確認') || '{"due_at":"2026-02-31T12:00:00Z"}',
    jsonb_set(pg_temp.proposal('応募フォームの作成'), '{origin,excerpt}', '"体 調の推測"'),
    pg_temp.proposal('別の人の資料'), pg_temp.proposal('年末の買い物')
  ));
  first_id := (r#>>'{0,id}')::uuid;
  next_id := (r#>>'{7,id}')::uuid;
  if first_id is null or (select array_agg(e->>'status') from jsonb_array_elements(r) e)
      is distinct from array['created','duplicate','duplicate','duplicate','invalid','invalid','invalid','created','created','created']
    or r#>>'{1,id}' is distinct from first_id::text or r#>>'{2,id}' is distinct from first_id::text
    or r#>>'{3,id}' is distinct from existing::text or r::text ~ 'title|origin|hash|excerpt|url'
    then raise exception '重複・不正を含む提案の順または返却項目が違う %', r; end if;
  if public.fm_mcp_tasks(token)::text like '%' || first_id || '%' or public.fm_mcp_schedule(token)->'deadlines' <> '[]'
    then raise exception '受け入れる前の候補が作業になった'; end if;
  begin
    perform count(*) from public.fm_task_origins;
    raise exception 'anon が出どころを読めた';
  exception when insufficient_privilege then null; end;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', md5('propose-other')::uuid::text, true);
  if exists (select from public.fm_task_origins) then raise exception '他人の出どころを読めた'; end if;
  perform set_config('request.jwt.claim.sub', u::text, true);
  if not exists (select from public.fm_tasks t join public.fm_task_origins o on o.task_id = t.id
    where t.id = first_id and t.source = 'mcp' and t.status = 'inbox' and t.due_at = '2026-12-28 03:00Z'
      and o.kind = 'mail' and o.label = 'ゼミからの連絡' and o.excerpt = '担当分を提出してください'
      and o.url = 'https://lab.example.invalid/files')
    or not exists (select from public.fm_task_origins o where o.task_id = next_id and o.excerpt is null)
    or exists (select from public.fm_task_nodes where task_id = first_id) then raise exception 'Inbox の保存項目が違う'; end if;
  begin
    update public.fm_task_origins set label = '書き換え';
    raise exception '出どころを偽装できた';
  exception when insufficient_privilege then null; end;
  update public.fm_tasks set title = '名前を変更した資料', status = 'done' where id = existing;
  update public.fm_tasks set status = 'open' where id = first_id;
  if not exists (select from public.fm_task_origins where task_id = first_id) then raise exception '受け入れで出どころが消えた'; end if;
  set local role anon;
  r := public.fm_mcp_propose_tasks(token, jsonb_build_array(pg_temp.proposal('連絡網の整理', 'read')));
  if (r#>>'{0,id}')::uuid is distinct from existing then raise exception '重複で結んだ参照が改題後に外れた'; end if;
  r := public.fm_mcp_propose_tasks(md5('proposal-2'), jsonb_build_array(pg_temp.proposal('連絡網の整理', 'read')));
  if r#>>'{0,status}' is distinct from 'created' then raise exception '異なる接続元の参照が衝突した'; end if;
  set local role authenticated;
  delete from public.fm_tasks where id = next_id;
  if exists (select from public.fm_task_origins where task_id = next_id) then raise exception '削除後に出どころが残った'; end if;
  reset role;
  if (select count(*) from fm_private.mcp_writes where user_id = u) <> 5
    then raise exception '重複・不正が枠を使った、または削除で枠が戻った'; end if;
end
$$;

do $$
declare
  u uuid := md5('propose-owner')::uuid;
  token text := md5('proposal-2');
  model text := 'sarashina3-embedding';
  a text := '研究計画の概要';
  b text := '論文の構想を要約';
  c text := '調査票を印刷する';
  item jsonb := pg_temp.query_item(a, 1);
  repeat_hash text := fm_private.task_query_hash('再確認');
  queries jsonb := jsonb_build_object('model', model, 'hashes', jsonb_build_array(
    item->>'text_hash', fm_private.task_query_hash(b), fm_private.task_query_hash(c)),
    'values', jsonb_build_array(pg_temp.query_item(b, 0.91), pg_temp.query_item(c, 0.89)));
  existing uuid;
  r jsonb;
begin
  -- 8/10 と 7/10 の2文字組が一致する架空の用件、同じ接頭辞で番号だけ違う用件を比較する。
  if fm_private.mcp_overlap('ゼミの参加申込書を送る','ゼミの参加申込書を出す') <> 0.80
    or fm_private.mcp_overlap('ゼミの参加申込書を送る','ゼミの参加申込書に記入') <> 0.70
    or fm_private.mcp_similarity('英語の演習第1章','英語の演習第2章',null,null) >= 0.80
    then raise exception '文字の重なりで別の用件を消した、または表記違いを取り逃した'; end if;
  insert into public.fm_tasks(user_id, title, status) values (u,'体 調の話','inbox'), (u,'担当 contact@example.invalid','open');
  insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at) values (u,'ai-v2',now());
  insert into public.fm_tasks(user_id,title,status) values (u,a,'inbox') returning id into existing;
  insert into public.fm_query_embeddings(user_id, text_hash, model, embedding)
    select u, q.text_hash, model, q.embedding from jsonb_to_record(item) q(text_hash text, embedding real[]);
  set local role anon;
  r := public.fm_mcp_proposal_context(token, model, array[b,c]);
  if not (r->'titles' ? a) or r::text ~ '他人専用|名前を変更|excerpt|goal|embedding|user_id|体 調|contact' or jsonb_array_length(r->'cached') <> 1
    then raise exception '本人の未完了・Inbox の題名とキャッシュ以外が含まれた'; end if;
  r := public.fm_mcp_propose_tasks(token, jsonb_build_array(pg_temp.proposal(b),pg_temp.proposal(c)), queries);
  if r#>>'{0,status}' is distinct from 'duplicate' or r#>>'{0,id}' is distinct from existing::text
    or r#>>'{1,status}' is distinct from 'created' then raise exception '単位ベクトルの類似度 0.91 と 0.89 を区別できない %', r; end if;
  reset role;
  if (select count(*) from public.fm_query_embeddings where user_id = u) <> 3 then raise exception '問いを再利用できない'; end if;
  insert into public.fm_query_embeddings(user_id, text_hash, model, embedding, used_at)
    select u, encode(sha256(convert_to(i::text,'UTF8')), 'hex'), 'earlier', array_fill(0::real,array[1536]), now() - interval '1 day'
    from generate_series(1,125) i;
  set local role anon;
  perform public.fm_mcp_propose_tasks(token, jsonb_build_array(pg_temp.proposal('再確認')), jsonb_build_object(
    'model',model,'hashes',jsonb_build_array(item->>'text_hash',repeat_hash),
    'values',jsonb_build_array(jsonb_build_object('text_hash',repeat_hash,'embedding',item->'embedding'))));
  reset role;
  if (select count(*) from public.fm_query_embeddings where user_id = u) <> 128
    or (select count(*) from public.fm_query_embeddings where user_id = u and fm_query_embeddings.model = 'sarashina3-embedding') <> 4
    then raise exception 'anon 経由の問いで本人のキャッシュ上限を保てない'; end if;
  update public.fm_profiles set ai_consent_version = null, ai_consent_at = null where user_id = u;
  set local role anon;
  r := public.fm_mcp_propose_tasks(token, jsonb_build_array(pg_temp.proposal(b)), queries);
  if r#>>'{0,status}' is distinct from 'created' then raise exception '同意を取り消した後も埋め込みを使った'; end if;
  for i in 1..12 loop perform public.fm_mcp_add_task(token, '直接頼んだ用件'); end loop;
  r := public.fm_mcp_propose_tasks(md5('proposal-3'), jsonb_build_array(
    pg_temp.proposal('本を返す'), pg_temp.proposal('手紙を出す'), pg_temp.proposal('本を返す')));
  if r#>>'{0,status}' is distinct from 'created' or r#>>'{1,status}' is distinct from 'limit'
    or r#>>'{2,status}' is distinct from 'duplicate' then raise exception '接続をまたぐ上限の扱いが違う %', r; end if;
  begin
    perform public.fm_mcp_add_task(token, '上限を確認する');
    raise exception 'add_task で上限を超えた';
  exception when program_limit_exceeded then null; end;
  reset role;
  update fm_private.mcp_writes set written_at = now() - interval '25 hours' where user_id = u;
  update public.fm_mcp_grants set revoked_at = now() where id = md5('propose-grant-2')::uuid;
  set local role anon;
  perform public.fm_mcp_add_task(md5('proposal-3'), '翌日の用件');
  begin
    perform public.fm_mcp_proposal_context(token, model, array[a]);
    raise exception '取り消した許可で文脈が読めた';
  exception when invalid_authorization_specification then null; end;
end
$$;
rollback;
