\set ON_ERROR_STOP on
begin;
insert into auth.users values (md5('rank-a')::uuid), (md5('rank-b')::uuid);
insert into fm_profiles(user_id,ai_consent_version,ai_consent_at)
  select md5(label)::uuid,'ai-v2',now() from unnest(array['rank-a','rank-b']) label;
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('rank-a')::uuid::text, true);
do $$
declare
  u uuid := auth.uid(); other_user uuid := md5('rank-b')::uuid;
  task uuid := gen_random_uuid(); inbox uuid := gen_random_uuid(); pending uuid := gen_random_uuid();
  model text := 'sarashina3-embedding'; job jsonb; reply jsonb; previous uuid; i int; names text[];
  scores int[] := array[0,10,20,30,40,50,60,70,80,90,100,100];
  padding real[] := array_fill(0::real, array[1534]);
  x extensions.vector := (array[1,0]::real[] || padding)::extensions.vector;
  y extensions.vector := (array[0,1]::real[] || padding)::extensions.vector;
begin
  insert into fm_tasks(id,title,goal,status) values (task,'図案を作る','提出する','open'),(inbox,'候補','','inbox');
  insert into fm_memories(id,kind,body,context_kind,created_at)
    select md5('rank-m-'||k)::uuid,'long','資料'||k,case k%4 when 2 then 'way' else 'fact' end,
      now()+ k*interval '1 minute' from generate_series(1,14) k;
  insert into fm_memories(kind,body,context_kind,context,created_at) values
    ('long','自宅では集中できる','place','{"place":"home","stance":"suits","load":"heavy"}',now()+interval '1 hour'),
    ('long','夜は軽い作業を避ける','time','{"startMinute":60,"endMinute":120,"weekdays":null,"stance":"avoid","load":"light"}',now()+interval '1 hour');
  if (select body from fm_related_task_memories(array[task],'{}',model,1)) is distinct from '資料14'
    then raise exception '未計算は新しい順'; end if;
  select array_agg(body) into names from fm_related_task_memories(array[task],'{}',model,5,array['way','fact']);
  if names is distinct from array['資料14','資料10','資料6','資料2','資料13']
    then raise exception '分解では未計算のとき進め方を先にして新しい順'; end if;
  set local role service_role;
  if fm_claim_embedding(null,inbox) is not null or fm_claim_memory_rank(u,inbox) is not null
    then raise exception '確認前の候補を外へ送れた'; end if;
  set local role authenticated;
  if exists (select from fm_related_task_memories(array[inbox],'{}',model,5))
    or fm_memory_search_status(model)->>'taskCount' <> '1' then raise exception '未承認分を検索に使えた'; end if;
  update fm_tasks set status = 'open' where id = inbox;
  set local role service_role;
  job := fm_claim_embedding(null, task);
  if job->>'task_status' is distinct from 'open'
    or job->>'goal' is distinct from '提出する' or job->>'title' is distinct from '図案を作る'
    or not fm_finish_embedding((job->>'ticket')::uuid,model,x) then raise exception 'タスクの取得'; end if;
  if fm_claim_memory_rank(u, task) is not null then raise exception '記憶の計算中に採点開始'; end if;
  set local role authenticated;
  if (select body from fm_related_task_memories(array[task],'{}',model,1)) is distinct from '資料14'
    then raise exception '記憶の計算中は新しい順'; end if;
  set local role service_role;
  for k in 1..15 loop
    job := fm_claim_embedding(u,null);
    if job is null then raise exception '記憶または承認済みの用事がない'; end if;
    if job->>'kind' = 'memory' then
      i := substr(job->>'body',3)::int;
      if not fm_finish_embedding((job->>'ticket')::uuid, model,
        (array[i,i*(i-1)]::real[] || padding)::extensions.vector) then raise exception '記憶の保存'; end if;
    elsif job->>'title' <> '候補' or not fm_finish_embedding((job->>'ticket')::uuid,model,y)
      then raise exception '承認した用事の保存'; end if;
  end loop;
  if fm_claim_embedding(u,null) is not null then raise exception '場所と時間帯は埋め込まない'; end if;
  set local role authenticated;
  select array_agg(body) into names from fm_related_task_memories(array[task,inbox],'{}',model,4);
  if names is distinct from array['資料1','資料14','資料2','資料13'] then raise exception 'タスク別のコサイン距離 %',names; end if;
  select array_agg(body) into names from fm_related_task_memories(array[task],'{}',model,3,array['way','fact']);
  if names is distinct from array['資料1','資料2','資料3']
    then raise exception '分解の類似順で場所・時間帯の記憶が枠を占めた'; end if;
  if exists (select from fm_related_task_memories(array[task],'{}',model,2) m where to_jsonb(m) ? 'embedding')
    then raise exception '検索にベクトルが含まれる'; end if;
  update fm_profiles set ai_consent_version = 'ai-v3';
  insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('b',64),model,y);
  if (select body from fm_related_task_memories('{}',array[repeat('b',64)],model,1)) is distinct from '資料14'
    or exists (select from fm_related_task_memories('{}',array[repeat('b',64)],'previous',5))
    then raise exception '予定名のキャッシュかモデルが違う'; end if;
  set local role service_role;
  job := fm_claim_memory_rank(null,task);
  if job->>'ai_consent_version' is distinct from 'ai-v3' or job->>'task_status' is distinct from 'open'
    or jsonb_array_length(job->'candidates') is distinct from 12 or job#>>'{candidates,0,body}' <> '資料1'
    or job#>>'{candidates,11,body}' <> '資料12' or fm_claim_memory_rank(u,task) is not null
    then raise exception '1段目の候補・二重取得'; end if;
  previous := (job->>'ticket')::uuid;
  if fm_finish_memory_rank(previous,array[100]) or fm_finish_memory_rank(previous,array_fill(101,array[12]))
    or not fm_finish_memory_rank(previous,scores) or fm_finish_memory_rank(previous,scores)
    then raise exception '点数の長さ、範囲、二重保存'; end if;
  set local role authenticated;
  select array_agg(body) into names from fm_related_task_memories(array[task],'{}',model,16);
  if names is distinct from array['資料11','資料12','資料10','資料9','資料8']
    then raise exception '2段目の上位と同点処理 %',names; end if;
  select array_agg(body) into names from fm_related_task_memories(array[task],'{}',model,5,array['way','fact']);
  if names is distinct from array['資料11','資料12','資料10','資料9','資料8']
    then raise exception '分解で採点済みの事実と進め方の順序が違う'; end if;
  if (select count(*) from fm_related_task_memories(array[task,task],'{}',model,16)) <> 5
    or (select count(*) from fm_task_memory_links where score = 100) <> 2
    then raise exception '重複か保存した点数'; end if;
  insert into fm_tasks(id,title) values (pending,'未計算');
  reply := fm_memory_search_status(model);
  if (reply - 'tasks' - 'lastCalculatedAt' - 'lastEmbeddedAt') is distinct from
    '{"memoryCount":16,"semanticMemoryCount":14,"embeddedMemoryCount":14,"taskCount":3,"embeddedTaskCount":2}'::jsonb
    or reply->>'lastCalculatedAt' is null or reply->>'lastEmbeddedAt' is null or reply::text ~ '資料|図案|候補'
    or not (reply->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',task,'linkCount',5),
      jsonb_build_object('taskId',pending,'linkCount',0,'lastCalculatedAt',null))) then raise exception '本人の件数'; end if;
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  if exists (select task_id from fm_task_embeddings) or exists (select from fm_task_memory_links)
    or exists (select from fm_related_task_memories(array[task],array[repeat('b',64)],model,16))
    or fm_memory_search_status(model)->>'taskCount' <> '0' then raise exception '別の利用者から読めた'; end if;
  perform set_config('request.jwt.claim.sub',u::text,true);
  delete from fm_memories where body = '資料14';
  set local role service_role;
  if fm_claim_memory_rank(u,task) is distinct from '{"unchanged":true}'::jsonb then raise exception '同じ候補の再課金'; end if;
  job := fm_claim_memory_rank(u,inbox);
  set local role authenticated;
  update fm_memories set context_kind = 'way', context = null where body = '資料11';
  if (select count(*) from fm_task_memory_links) <> 4 then raise exception '種類だけの変更で古いリンクが残った'; end if;
  update fm_memories set body = '変更した資料' where body = '資料11';
  if (select count(*) from fm_task_memory_links) <> 4 then raise exception '変更した記憶との古いリンク'; end if;
  set local role service_role;
  if fm_finish_memory_rank((job->>'ticket')::uuid,scores) then raise exception '採点中の記憶の変更'; end if;
  job := fm_claim_embedding(u,null);
  if job->>'body' is distinct from '変更した資料' or not fm_finish_embedding((job->>'ticket')::uuid,model,x)
    then raise exception '再埋め込み'; end if;
  job := fm_claim_memory_rank(u,task);
  if job->>'ticket' is null or not fm_finish_memory_rank((job->>'ticket')::uuid,array_fill(0,array[12]))
    then raise exception '関連なしの採点'; end if;
  set local role authenticated;
  if exists (select from fm_task_memory_links) or not exists (select from fm_related_task_memories(array[task],'{}',model,1))
    then raise exception '関連なしで類似検索に戻らない'; end if;
  update fm_tasks set planned_at = now() where id = task;
  if not exists (select task_id from fm_task_embeddings where task_id = task) then raise exception '予定変更で失効'; end if;
  update fm_tasks set goal = '目標変更' where id = task;
  set local role service_role;
  job := fm_claim_embedding(u,task);
  set local role authenticated;
  update fm_tasks set title = '新しい題名' where id = task;
  set local role service_role;
  if job->>'goal' is distinct from '目標変更' or fm_finish_embedding((job->>'ticket')::uuid,model,x)
    then raise exception 'タスク変更後の書き戻し'; end if;
  job := fm_claim_memory_rank(u,inbox);
  set local role authenticated;
  update fm_profiles set ai_consent_version = null, ai_consent_at = null;
  if exists (select from fm_related_task_memories(array[inbox],'{}',model,5)) then raise exception '同意撤回後の検索'; end if;
  begin
    insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('c',64),model,y);
    raise exception '同意撤回後に検索用キャッシュを書き込めた';
  exception when insufficient_privilege then null; end;
  set local role service_role;
  if job->>'ticket' is null or fm_finish_memory_rank((job->>'ticket')::uuid,scores)
    or fm_claim_embedding(u,task) is not null then raise exception '同意撤回後の保存と送信'; end if;
  set local role authenticated;
  update fm_profiles set ai_consent_version = 'ai-v2', ai_consent_at = now();
  set local role service_role;
  if fm_finish_memory_rank((job->>'ticket')::uuid,scores) then raise exception '再同意で古い採点が戻った'; end if;
  set local role authenticated;
  update fm_tasks set status = 'done',completed_at = now() where id = inbox;
  if exists (select task_id from fm_task_embeddings where task_id = inbox)
    or exists (select from fm_related_task_memories(array[inbox],'{}',model,5)) then raise exception '完了後に検索できた'; end if;
  update fm_tasks set status = 'open',completed_at = null where id = inbox;
  set local role service_role;
  if fm_claim_embedding(u,inbox) is null then raise exception '再開で未登録'; end if;
end $$;
rollback;
select 'memory ranking ok' as result;
begin;
insert into auth.users values (md5('history-m')::uuid), (md5('history-other')::uuid);
insert into fm_profiles(user_id, display_name, ai_consent_version, ai_consent_at)
  values (md5('history-m')::uuid, '架空の呼び名', 'ai-v2', now());
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('history-m')::uuid::text, true);
do $$
declare
  u uuid := auth.uid(); other_user uuid := md5('history-other')::uuid;
  original uuid := gen_random_uuid(); fresh uuid; task uuid; used_at timestamptz; job jsonb; model text := 'sarashina3-embedding';
  vec extensions.vector := (array[1]::real[] || array_fill(0::real,array[1535]))::extensions.vector;
begin
  insert into fm_memories(id, kind, body, context_kind, source, basis, confirmed_at, created_at)
    values (original,'long','前は図から始めた','way','observed','inferred',null,now()-interval '100 days');
  set local role service_role;
  job := fm_claim_embedding(u,null);
  if job is not null then raise exception '未承認の記憶を埋め込みに送った'; end if;
  set local role authenticated;
  insert into fm_memories(kind, body, context_kind, source, confidence, created_at)
    values ('long','今は目次を作る','fact','manual',85,now()-interval '120 days') returning id into fresh;
  insert into fm_tasks(title) values ('資料を作る') returning id into task;
  if (select id from fm_related_task_memories(array[task],'{}',model,1,array['way','fact'])) is distinct from fresh
    then raise exception '古く未確認の推測を後に回さなかった'; end if;
  set local role postgres;
  update fm_memories set confirmed_at = now() where id = original;
  set local role service_role;
  for k in 1..3 loop
    job := fm_claim_embedding(u,null);
    if job is null or job->>'display_name' is distinct from '架空の呼び名' or not fm_finish_embedding((job->>'ticket')::uuid,model,vec)
      then raise exception '承認後の埋め込み'; end if;
    exit when job->>'context_kind' = 'way' and job->>'confirmed_at' is not null;
  end loop;
  if job->>'context_kind' is distinct from 'way' or job->>'confirmed_at' is null then raise exception '承認後の対象が無い'; end if;
  set local role authenticated;
  perform fm_use_memories(array[original]);
  select last_used_at into used_at from fm_memories where id = original;
  perform fm_use_memories(array[original]);
  if (select last_used_at from fm_memories where id = original) is distinct from used_at
    then raise exception '同じ日の利用で繰り返し書き込んだ'; end if;
  if not exists (select from fm_memories where id = original and last_used_at is not null)
    or not exists (select from fm_memory_embeddings where memory_id = original)
    or exists (select from fm_memories where id = fresh and last_used_at is not null)
    then raise exception '利用記録で未使用行や索引を変更した'; end if;
  perform set_config('request.jwt.claim.sub', other_user::text, true);
  perform fm_use_memories(array[fresh]);
  perform set_config('request.jwt.claim.sub',u::text,true);
  if exists (select from fm_memories where id = fresh and last_used_at is not null) then raise exception '他人の利用日を更新'; end if;
  set local role postgres;
  update fm_memories set superseded_by = fresh, superseded_at = now() where id = original;
  set local role authenticated;
  if exists (select from fm_memories where id = original)
    or exists (select from fm_memory_embeddings where memory_id = original)
    or exists (select from fm_related_task_memories(array[task],'{}',model,16) where id = original)
    or fm_memory_search_status(model)->>'memoryCount' <> '1' then raise exception '置き換え前の記憶を読めた'; end if;
  delete from fm_memories where id = fresh;
  if exists (select from fm_memories where id = original) then raise exception '置き換え先を消すと古い記憶が復活した'; end if;
end $$;
rollback;
select 'memory provenance ok' as result;

begin;
insert into auth.users values (md5('call-to-decomposition')::uuid);
insert into fm_profiles(user_id,ai_consent_version,ai_consent_at)
  values (md5('call-to-decomposition')::uuid,'ai-v2',now());
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('call-to-decomposition')::uuid::text,true);
do $$
declare
  u uuid := auth.uid(); review uuid; proposal uuid; task uuid; remembered uuid;
  observed timestamptz := now() - interval '1 week';
  statement text := '発表では先に聞き手の質問を書き出す';
  model text := 'sarashina3-embedding'; job jsonb;
  padding real[] := array_fill(0::real, array[1534]);
  talk extensions.vector := (array[1,0]::real[] || padding)::extensions.vector;
  other extensions.vector := (array[0,1]::real[] || padding)::extensions.vector;
begin
  insert into fm_calls(kind,started_at) values ('manual',observed) returning id into review;
  insert into fm_call_items(call_id,item_group,title,detail)
    values (review,'memory',statement,'{"lasting":true,"memoryInfo":{"contextKind":"way","basis":"said","confidence":90}}')
    returning id into proposal;
  set local role service_role;
  if fm_claim_embedding(u,null) is not null then raise exception '通話の確認待ちを埋め込みに送った'; end if;
  set local role authenticated;
  perform fm_apply_call_review(review,array[proposal],'[]','[]','[]',
    jsonb_build_array(jsonb_build_object('item_id',proposal,'kind','long','body',statement)),'[]','{}',true);
  select id into strict remembered from fm_memories where call_id=review and source='call' and basis='said'
    and observed_at=observed and confirmed_at is not null and context_kind='way' and body=statement;
  set local role service_role;
  job := fm_claim_embedding(u,null);
  if job->>'body' is distinct from statement or job->>'context_kind' is distinct from 'way'
    or not fm_finish_embedding((job->>'ticket')::uuid,model,talk) then raise exception '通話の記憶を索引に保存できない'; end if;
  set local role authenticated;
  insert into fm_memories(kind,body,context_kind,confirmed_at) values ('long','本は色ごとに並べる','way',now()+interval '1 minute');
  insert into fm_memories(kind,body,context_kind,basis,confirmed_at,created_at)
    values ('long','未確認の推測','way','inferred',null,now()+interval '2 minutes');
  insert into fm_tasks(title) values ('発表資料を作る') returning id into task;
  if (select body from fm_related_task_memories(array[task],'{}',model,1,array['way','fact'])) is distinct from '本は色ごとに並べる'
    then raise exception '未計算時に未確認の推測が確認済みの進め方を押し出した'; end if;
  set local role service_role;
  job := fm_claim_embedding(u,null);
  if job->>'body' is distinct from '本は色ごとに並べる' or not fm_finish_embedding((job->>'ticket')::uuid,model,other)
    then raise exception '比較用の記憶を保存できない'; end if;
  job := fm_claim_embedding(null,task);
  if job->>'title' is distinct from '発表資料を作る' or not fm_finish_embedding((job->>'ticket')::uuid,model,talk)
    then raise exception '分解前のタスクを保存できない'; end if;
  job := fm_claim_memory_rank(u,task);
  if job#>>'{candidates,0,id}' is distinct from remembered::text or not fm_finish_memory_rank((job->>'ticket')::uuid,array[98,0])
    then raise exception '通話の記憶が類似度順の候補に入らない'; end if;
  set local role authenticated;
  if (select id from fm_related_task_memories(array[task],'{}',model,1,array['way','fact'])) is distinct from remembered
    then raise exception '分解で通話の進め方が新着の別の記憶よりも後になった'; end if;
  perform fm_use_memories(array[remembered]);
  if not exists (select from fm_task_memory_links where task_id=task and memory_id=remembered and score=98)
    or (select array_agg(id) from fm_memories where last_used_at is not null) is distinct from array[remembered]
    then raise exception '分解に使った通話の記憶にリンクと利用日が残らない'; end if;
end $$;
rollback;
select 'call memory to decomposition ok' as result;
