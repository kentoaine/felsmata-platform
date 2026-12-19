insert into auth.users values (md5('embedding-seed')::uuid);
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('embedding-seed')::uuid::text, true);
insert into public.fm_memories(id, kind, body, context_kind) values
  (md5('embedded-fact')::uuid, 'long', '済み', 'fact'),
  (md5('previous-model')::uuid, 'long', '旧モデル', null),
  (md5('empty-vector')::uuid, 'long', 'ゼロ', 'fact'),
  (md5('new-way')::uuid, 'long', '進め方', 'way'),
  (md5('seed-short')::uuid, 'short', '短期', null);
insert into public.fm_memory_embeddings(memory_id, model, embedding) values
  (md5('embedded-fact')::uuid, 'sarashina3-embedding', array[3,4]::real[] || array_fill(0::real, array[1534])),
  (md5('previous-model')::uuid, 'previous', array[1]::real[] || array_fill(0::real, array[1535])),
  (md5('empty-vector')::uuid, 'sarashina3-embedding', array_fill(0::real, array[1536]));
insert into public.fm_query_embeddings(text_hash, model, embedding) values
  (repeat('a',64), 'sarashina3-embedding', array[3,4]::real[] || array_fill(0::real, array[1534]));
insert into public.fm_tasks(title, status) values ('未着手','open'), ('候補','inbox'), ('済み','done');
commit;
