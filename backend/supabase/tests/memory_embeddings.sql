\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';

do $$
declare
  call uuid;
  added uuid;
  changed uuid;
  legacy uuid;
  original uuid;
  older uuid;
  qx uuid;
  qy uuid;
  stale uuid;
  x real[] := array[1,0]::real[] || array_fill(0::real, array[1534]);
  y real[] := array[0,1]::real[] || array_fill(0::real, array[1534]);
  mixed real[] := array[0.6,0.8]::real[] || array_fill(0::real, array[1534]);
  unrelated real[] := array[0,0,1]::real[] || array_fill(0::real, array[1533]);
  ranked text[];
  preference text;
begin
  insert into public.fm_memories(kind, body, context_kind) values ('long', '変更前', 'fact') returning id into original;
  insert into public.fm_memory_embeddings(memory_id, model, embedding) values (original, 'current', x);
  insert into public.fm_memories(kind, body, created_at) values ('long', '別の通話', now() + interval '1 minute') returning id into older;
  insert into public.fm_memory_embeddings(memory_id, model, embedding) values (older, 'previous', x);
  insert into public.fm_memories(kind, body, context_kind) values ('long', '好み', 'way'), ('short', '短期', null);

  insert into public.fm_calls(kind) values ('manual') returning id into call;
  insert into public.fm_call_items(call_id, item_group, title, detail) values
    (call, 'memory', '追加', '{"memoryChange":{"action":"add","contextKind":"fact","context":null}}') returning id into added;
  insert into public.fm_call_items(call_id, item_group, title, detail) values
    (call, 'memory', '変更後', jsonb_build_object('memoryChange',
      jsonb_build_object('action', 'update', 'before', '変更前', 'id', original, 'contextKind', 'fact'))) returning id into changed;
  insert into public.fm_call_items(call_id, item_group, title) values (call, 'memory', '従来形式') returning id into legacy;
  insert into public.fm_call_items(call_id, item_group, title) values (call, 'memory', '却下');
  if public.fm_apply_call_review(call, array[added, changed, legacy], '[]', '[]', '[]',
      jsonb_build_array(jsonb_build_object('item_id', legacy, 'kind', 'long', 'body', '従来形式')), '[]', '{}', true)
      is distinct from 3 then raise exception '承認した件数が違う'; end if;
  if (select count(*) from public.fm_missing_memory_embeddings(call, 'current', 0, 100)) <> 5
    or (select count(*) from public.fm_missing_memory_embeddings(call, 'current', 0, 3)
          where body in ('追加', '変更後', '従来形式')) <> 3
    or (select id from public.fm_missing_memory_embeddings(call, 'current', 3, 1)) is distinct from older
    then raise exception '今回の3経路の事実を既存分より優先していない'; end if;
  if exists (select 1 from public.fm_memory_embeddings where memory_id = original)
    or public.fm_save_memory_embedding(original, encode(sha256(convert_to('変更前','UTF8')), 'hex'), 'current', x)
    then raise exception '変更前の埋め込みが残った、または書き戻せた'; end if;
  if not public.fm_save_memory_embedding(original, encode(sha256(convert_to('変更後','UTF8')), 'hex'), 'current', y)
    then raise exception '変更後の本文の保存に失敗'; end if;
  insert into public.fm_memory_embeddings(memory_id, model, embedding)
    select id, 'current', case when body = '従来形式' then mixed else unrelated end
    from public.fm_memories where body in ('追加', '従来形式');
  if (select array_agg(body order by body) from public.fm_missing_memory_embeddings(call, 'current', 0, 100))
      is distinct from array['別の通話', '好み']
    then raise exception '現行モデルで保存済みの記憶が再度候補に出た、または進め方が候補に出ない'; end if;

  insert into public.fm_query_embeddings(text_hash, model, embedding) values (repeat('a',64), 'current', x) returning id into qx;
  insert into public.fm_query_embeddings(text_hash, model, embedding) values (repeat('b',64), 'current', y) returning id into qy;
  insert into public.fm_query_embeddings(text_hash, model, embedding) values (repeat('a',64), 'previous', x) returning id into stale;
  select array_agg(body) into ranked from public.fm_search_call_memories(array[qx,qy,stale], 'current', 16);
  if ranked is distinct from array['変更後', '従来形式', '追加']
    or (select body from public.fm_search_call_memories(array[qx], 'current', 1)) is distinct from '従来形式'
    or exists (select 1 from public.fm_search_call_memories(array[stale], 'current', 16))
    or (select body from public.fm_search_call_memories(array[stale], 'previous', 16)) is distinct from '別の通話'
    then raise exception '最大の内積の順、上限、またはモデルが違う'; end if;
  if exists (select 1 from public.fm_search_call_memories(array[qx,qy], 'current', 16) m where to_jsonb(m) ? 'embedding')
    then raise exception '検索結果がベクトルを含む'; end if;

  foreach preference in array array['place','time'] loop
    update public.fm_memories set context_kind = preference, context = '{}'::jsonb where id = original;
    if exists (select 1 from public.fm_memory_embeddings where memory_id = original)
      or public.fm_save_memory_embedding(original, encode(sha256(convert_to('変更後','UTF8')), 'hex'), 'current', x)
      then raise exception '事実からの変更で埋め込みが失効しなかった'; end if;
    update public.fm_memories set context_kind = 'fact', context = null where id = original;
    insert into public.fm_memory_embeddings(memory_id, model, embedding) values (original, 'current', x);
  end loop;
  update public.fm_memories set context_kind = 'way' where id = original;
  if exists (select 1 from public.fm_memory_embeddings where memory_id = original)
    then raise exception '事実から進め方への変更で埋め込みが失効しなかった'; end if;
  if not public.fm_save_memory_embedding(original, encode(sha256(convert_to('変更後','UTF8')), 'hex'), 'current', y)
    then raise exception '進め方の埋め込みを保存できない'; end if;
  if exists (select 1 from public.fm_search_call_memories(array[qx,qy], 'current', 16) m where m.id = original)
    or (select body from public.fm_search_call_memories(array[qy], 'current', 1, array['fact','way'])) is distinct from '変更後'
    or (select count(*) from public.fm_search_call_memories(array[qx,qy], 'current', 16, array['fact','way'])) <> 3
    or exists (select 1 from public.fm_search_call_memories(array[qx,qy], 'current', 16, array['place','time']))
    then raise exception '通話の検索に進め方が混ざった、または分解の検索で進め方を引けない'; end if;
  update public.fm_memories set context_kind = 'fact' where id = original;
  insert into public.fm_memory_embeddings(memory_id, model, embedding) values (original, 'current', x);
  update public.fm_memories set body = body where id = original;
  if not exists (select 1 from public.fm_memory_embeddings where memory_id = original)
    then raise exception '本文が同じなのに失効した'; end if;
  delete from public.fm_memories where id = original;
  if exists (select 1 from public.fm_memory_embeddings where memory_id = original)
    then raise exception '記憶を消しても埋め込みが残った'; end if;
  begin
    update public.fm_memory_embeddings set embedding = array[1]::real[] where memory_id = older;
    raise exception '次元の違う事実の埋め込みを保存できた';
  exception when check_violation then null; end;
  begin
    update public.fm_query_embeddings set embedding = array[1]::real[] where id = qx;
    raise exception '次元の違う問いの埋め込みを保存できた';
  exception when check_violation then null; end;
  perform set_config('test.owned_query', qx::text, true);
  perform set_config('test.owned_memory', older::text, true);
end
$$;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$
declare
  other_query uuid := current_setting('test.owned_query')::uuid;
  other_memory uuid := current_setting('test.owned_memory')::uuid;
  own uuid;
  v real[] := array[1::real] || array_fill(0::real, array[1535]);
begin
  if exists (select 1 from public.fm_memory_embeddings) or exists (select 1 from public.fm_query_embeddings)
    or exists (select 1 from public.fm_missing_memory_embeddings(gen_random_uuid(), 'current', 0, 100))
    then raise exception '他人の行を読めた'; end if;
  begin
    insert into public.fm_memory_embeddings(memory_id, model, embedding) values (other_memory, 'current', v);
    raise exception '他人の記憶に書き込めた';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.fm_query_embeddings(user_id, text_hash, model, embedding)
      values ('00000000-0000-0000-0000-0000000000e1', repeat('d',64), 'current', v);
    raise exception '他人のキャッシュを作成できた';
  exception when insufficient_privilege then null; end;
  insert into public.fm_memories(kind, body) values ('long', '別の利用者の事実') returning id into own;
  insert into public.fm_memory_embeddings(memory_id, model, embedding) values (own, 'current', v);
  if exists (select 1 from public.fm_search_call_memories(array[other_query], 'current', 16))
    then raise exception '他人の問いを使えた'; end if;
  insert into public.fm_query_embeddings(text_hash, model, embedding) values (repeat('a',64), 'current', v);
  insert into public.fm_query_embeddings(text_hash, model, embedding, used_at)
    select lpad(i::text, 64, '0'), 'current', v, now() - i * interval '1 minute' from generate_series(1,127) i;
  update public.fm_query_embeddings set used_at = now() where text_hash = lpad('127',64,'0');
  insert into public.fm_query_embeddings(text_hash, model, embedding) values (repeat('f',64), 'current', v);
  if (select count(*) from public.fm_query_embeddings) <> 128
    or exists (select 1 from public.fm_query_embeddings where text_hash = lpad('126',64,'0'))
    or not exists (select 1 from public.fm_query_embeddings where text_hash = lpad('127',64,'0'))
    then raise exception '最終使用日が一番古い問いを削除していない'; end if;
end
$$;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$
begin
  if (select count(*) from public.fm_query_embeddings) <> 3
    or (select count(*) from public.fm_search_call_memories(array[current_setting('test.owned_query')::uuid], 'current', 16)) <> 2
    then raise exception '他人の記憶が混ざった、または本人の問いが消えた'; end if;
end
$$;
set local role anon;
do $$
begin
  perform public.fm_search_call_memories('{}', 'current', 16);
  raise exception 'anon が検索できた';
exception when insufficient_privilege then null;
end
$$;
rollback;
select 'memory embeddings ok' as result;
