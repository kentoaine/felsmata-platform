\set ON_ERROR_STOP on
begin;
do $$
declare u uuid := md5('embedding-seed')::uuid; permission regprocedure;
begin
  if not exists (select from fm_memories where user_id = u) or exists (
    select from fm_memories where user_id = u and (source <> 'call' or basis <> 'said'
      or confirmed_at is distinct from created_at or last_used_at is not null or superseded_at is not null))
    then raise exception '移行した記憶の由来・確認日時'; end if;
  if (select count(*) from pg_attribute where attname = 'embedding'
      and attrelid in ('public.fm_query_embeddings'::regclass,'public.fm_memory_embeddings'::regclass,
        'public.fm_task_embeddings'::regclass)
      and atttypid = 'extensions.vector'::regtype and atttypmod = 1536) <> 3
    or (select extensions.vector_norm(embedding) from fm_memory_embeddings where memory_id = md5('embedded-fact')::uuid)
      is distinct from 5::float8
    or (select extensions.vector_norm(embedding) from fm_query_embeddings where user_id = u) is distinct from 5::float8
    or (select count(*) from fm_private.embedding_jobs where user_id = u and kind = 'task') <> 1
    or (select count(*) from fm_private.embedding_jobs where user_id = u and kind = 'memory') <> 3
    or exists (select from fm_private.embedding_jobs where item_id in (md5('embedded-fact')::uuid, md5('seed-short')::uuid))
    or public.fm_claim_embedding(u, null) is not null then raise exception '型・既存データの移行または未同意分の扱いが違う'; end if;
  foreach permission in array array['fm_claim_embedding(uuid,uuid)'::regprocedure,
    'fm_finish_embedding(uuid,text,extensions.vector)'::regprocedure, 'fm_reserve_query_embeddings(uuid,int,text)'::regprocedure,
    'fm_reserve_mcp_embeddings(text,int)'::regprocedure, 'fm_mcp_intake_memories(text)'::regprocedure,
    'fm_claim_memory_rank(uuid,uuid)'::regprocedure, 'fm_finish_memory_rank(uuid,int[])'::regprocedure] loop
    if has_function_privilege('anon', permission, 'execute') or has_function_privilege('authenticated', permission, 'execute')
      or not has_function_privilege('service_role', permission, 'execute') then raise exception '処理専用 RPC の権限 %', permission; end if;
  end loop;
  foreach permission in array array['fm_related_task_memories(uuid[],text[],text,int,text[])'::regprocedure,
    'fm_memory_search_status(text)'::regprocedure, 'fm_use_memories(uuid[])'::regprocedure] loop
    if has_function_privilege('anon',permission,'execute') or has_function_privilege('service_role',permission,'execute')
      or not has_function_privilege('authenticated',permission,'execute') then raise exception '本人の RPC の権限 %', permission; end if;
  end loop;
  if has_table_privilege('authenticated','fm_private.embedding_jobs','select,insert,update,delete')
    or has_table_privilege('authenticated','fm_private.embedding_requests','select,insert,update,delete')
    or has_table_privilege('authenticated','fm_memory_embeddings','insert,update,delete')
    or has_table_privilege('authenticated','fm_task_embeddings','insert,update,delete')
    or has_table_privilege('authenticated','fm_task_memory_links','insert,update,delete')
    then raise exception '処理待ち・計算結果への直接書き込みが可能'; end if;
end $$;
insert into auth.users values (md5('embedding-a')::uuid), (md5('embedding-b')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('embedding-a')::uuid::text, true);
do $$
declare
  u uuid := auth.uid(); v uuid := md5('embedding-b')::uuid;
  call uuid; added uuid; changed uuid; legacy uuid; original uuid; job jsonb; previous uuid;
  vec extensions.vector := (array[1]::real[] || array_fill(0::real,array[1535]))::extensions.vector;
  model text := 'sarashina3-embedding'; reply jsonb; seen text[] := '{}';
begin
  insert into fm_profiles(user_id,ai_consent_version,ai_consent_at) values (u,'ai-v1',now());
  insert into fm_memories(kind,body,context_kind) values ('long','変更前','fact') returning id into original;
  insert into fm_memories(kind,body,context_kind) values ('long','好み','way'),('short','短期',null);
  insert into fm_calls(kind) values ('manual') returning id into call;
  insert into fm_call_items(call_id,item_group,title,detail) values
    (call,'memory','追加','{"memoryChange":{"action":"add","contextKind":"fact","context":null}}') returning id into added;
  insert into fm_call_items(call_id,item_group,title,detail) values
    (call,'memory','変更後',jsonb_build_object('memoryChange',
      jsonb_build_object('action','update','before','変更前','id',original,'contextKind','fact'))) returning id into changed;
  insert into fm_call_items(call_id,item_group,title) values (call,'memory','従来形式') returning id into legacy;
  insert into fm_call_items(call_id,item_group,title) values (call,'memory','却下');
  if fm_apply_call_review(call,array[added,changed,legacy],'[]','[]','[]',
    jsonb_build_array(jsonb_build_object('item_id',legacy,'kind','long','body','従来形式')),'[]','{}',true)
    is distinct from 3 then raise exception '承認件数'; end if;

  set local role service_role;
  if fm_claim_embedding(u,null) is not null or fm_reserve_query_embeddings(u,1) <> 0
    then raise exception '旧版の同意で取得できた'; end if;
  set local role authenticated;
  update fm_profiles set ai_consent_version = 'ai-v2';
  set local role service_role;
  for i in 1..4 loop
    if i = 3 then
      set local role authenticated;
      update fm_profiles set ai_consent_version = 'ai-v3';
      set local role service_role;
    end if;
    job := fm_claim_embedding(u,null);
    seen := array_append(seen,job->>'body');
    if job->>'ai_consent_version' is distinct from (case when i < 3 then 'ai-v2' else 'ai-v3' end)
      or job->>'kind' <> 'memory' or not fm_finish_embedding((job->>'ticket')::uuid,model,vec)
      then raise exception '保存失敗'; end if;
  end loop;
  if not (seen @> array['追加','変更後','従来形式','好み']) or fm_claim_embedding(u,null) is not null
    then raise exception '却下と短期を除く承認分が違う'; end if;

  set local role authenticated;
  update fm_memories set body = body where id = original;
  if (select count(*) from fm_memory_embeddings) <> 4 then raise exception '無変更でも失効'; end if;
  update fm_memories set body = '中間' where id = original;
  set local role service_role;
  previous := (fm_claim_embedding(u,null)->>'ticket')::uuid;
  if previous is null or fm_claim_embedding(u,null) is not null then raise exception '二重取得'; end if;
  set local role authenticated;
  update fm_memories set body = '最終' where id = original;
  set local role service_role;
  job := fm_claim_embedding(u,null);
  if fm_finish_embedding(previous,model,vec) or job->>'body' is distinct from '最終' then raise exception '変更前の書き戻し'; end if;
  set local role authenticated;
  update fm_profiles set ai_consent_version = null, ai_consent_at = null;
  begin
    insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('e',64),model,vec);
    raise exception '同意撤回後に予定の埋め込みを保存できた';
  exception when insufficient_privilege then null; end;
  set local role service_role;
  if fm_finish_embedding((job->>'ticket')::uuid,model,vec) then raise exception '同意撤回中に書き戻せた'; end if;
  set local role authenticated;
  update fm_profiles set ai_consent_version = 'ai-v2', ai_consent_at = now();
  set local role service_role;
  previous := (job->>'ticket')::uuid;
  if fm_finish_embedding(previous,model,vec) then raise exception '再同意後に撤回前の結果を保存できた'; end if;
  job := fm_claim_embedding(u,null);
  if job is null then raise exception '再同意時に取得できない'; end if;
  set local role postgres;
  update fm_private.embedding_jobs set ready_at = now() - interval '1 second' where item_id = original;
  set local role service_role;
  previous := (job->>'ticket')::uuid;
  job := fm_claim_embedding(u,null);
  if job is null or fm_finish_embedding(previous,model,vec) then raise exception '回収時の古い結果を保存できた'; end if;
  begin
    perform fm_finish_embedding((job->>'ticket')::uuid,model,'[1]'::extensions.vector);
    raise exception '次元が違う';
  exception when data_exception then null; end;
  if not fm_finish_embedding((job->>'ticket')::uuid,model,null) or fm_claim_embedding(u,null) is not null
    then raise exception '対象外の文を毎回拾う'; end if;
  set local role authenticated;
  if exists (select from fm_memory_embeddings where memory_id = original) then raise exception '変更前が残存'; end if;
  insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('a',64),model,vec);
  insert into fm_query_embeddings(text_hash,model,embedding,used_at)
    select lpad(i::text,64,'0'),model,vec,now()-i*interval '1 minute' from generate_series(1,127) i;
  update fm_query_embeddings set used_at = now() where text_hash = lpad('127',64,'0');
  insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('f',64),model,vec);
  if (select count(*) from fm_query_embeddings) <> 128
    or exists (select from fm_query_embeddings where text_hash = lpad('126',64,'0'))
    or not exists (select from fm_query_embeddings where text_hash = lpad('127',64,'0'))
    then raise exception '問いの使用順'; end if;
  begin
    insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('b',64),model,'[1]');
    raise exception '問いの次元が違う';
  exception when data_exception then null; end;
  begin
    insert into fm_query_embeddings(user_id,text_hash,model,embedding) values (v,repeat('d',64),model,vec);
    raise exception '他人のキャッシュを作成できた';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v::text,true);
  reply := fm_memory_search_status(model);
  if exists (select from fm_memory_embeddings) or exists (select from fm_query_embeddings)
    or reply->>'memoryCount' <> '0' or reply->'tasks' <> '[]'::jsonb then raise exception '他人の行を読めた'; end if;

  set local role postgres;
  delete from fm_private.embedding_requests;
  set local role service_role;
  if fm_reserve_query_embeddings(v,8) <> 0 then raise exception '同意なしで予約できた'; end if;
  for i in 1..7 loop
    if fm_reserve_query_embeddings(u,8) <> 8 then raise exception '送信枠不足'; end if;
  end loop;
  if fm_reserve_query_embeddings(u,8) <> 4 or fm_reserve_query_embeddings(u,1) <> 0 then raise exception '60件を超えて予約'; end if;
  set local role postgres;
  update fm_private.embedding_requests set reserved_at = now() - interval '61 seconds';
  if fm_reserve_query_embeddings(u,1) <> 1 then raise exception '送信枠が戻らない'; end if;
end $$;
rollback;
delete from auth.users where id = md5('embedding-seed')::uuid;
select 'memory embeddings ok' as result;
