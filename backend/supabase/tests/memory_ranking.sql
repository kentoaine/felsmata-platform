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
  insert into fm_memories(id,kind,body,context_kind,context,created_at)
    select md5('rank-m-'||k)::uuid,'long','資料'||k,(array['place','time','way','fact'])[1+k%4],
      case k%4 when 0 then '{"place":"home","stance":"suits","load":"heavy"}'::jsonb
        when 1 then '{"startMinute":60,"endMinute":120,"weekdays":null,"stance":"avoid","load":"light"}'::jsonb end,
      now()+ k*interval '1 minute' from generate_series(1,14) k;
  if (select body from fm_related_task_memories(array[task],'{}',model,1)) is distinct from '資料14'
    then raise exception '未計算は新しい順'; end if;
  select array_agg(body) into names from fm_related_task_memories(array[task],'{}',model,5,array['way','fact']);
  if names is distinct from array['資料14','資料10','資料6','資料2','資料11']
    then raise exception '分解では未計算のとき進め方を先にして新しい順'; end if;
  set local role service_role;
  job := fm_claim_embedding(null, task);
  if job->>'goal' is distinct from '提出する' or job->>'title' is distinct from '図案を作る'
    or not fm_finish_embedding((job->>'ticket')::uuid,model,x) then raise exception 'タスクの取得'; end if;
  if fm_claim_memory_rank(u, task) is not null then raise exception '記憶の計算中に採点開始'; end if;
  set local role authenticated;
  if (select body from fm_related_task_memories(array[task],'{}',model,1)) is distinct from '資料14'
    then raise exception '記憶の計算中は新しい順'; end if;
  set local role service_role;
  for k in 1..15 loop
    job := fm_claim_embedding(u,null);
    if job is null then raise exception '記憶または Inbox がない'; end if;
    if job->>'kind' = 'memory' then
      i := substr(job->>'body',3)::int;
      if not fm_finish_embedding((job->>'ticket')::uuid, model,
        (array[i,i*(i-1)]::real[] || padding)::extensions.vector) then raise exception '記憶の保存'; end if;
    elsif job->>'title' <> '候補' or not fm_finish_embedding((job->>'ticket')::uuid,model,y)
      then raise exception 'Inbox の保存'; end if;
  end loop;
  set local role authenticated;
  select array_agg(body) into names from fm_related_task_memories(array[task,inbox],'{}',model,4);
  if names is distinct from array['資料1','資料14','資料2','資料13'] then raise exception 'タスク別のコサイン距離 %',names; end if;
  select array_agg(body) into names from fm_related_task_memories(array[task],'{}',model,3,array['way','fact']);
  if names is distinct from array['資料2','資料3','資料6']
    then raise exception '分解の類似順で場所・時間帯の記憶が枠を占めた'; end if;
  if exists (select from fm_related_task_memories(array[task],'{}',model,2) m where to_jsonb(m) ? 'embedding')
    then raise exception '検索にベクトルが含まれる'; end if;
  insert into fm_query_embeddings(text_hash,model,embedding) values (repeat('b',64),model,y);
  if (select body from fm_related_task_memories('{}',array[repeat('b',64)],model,1)) is distinct from '資料14'
    or exists (select from fm_related_task_memories('{}',array[repeat('b',64)],'previous',5))
    then raise exception '予定名のキャッシュかモデルが違う'; end if;
  set local role service_role;
  job := fm_claim_memory_rank(null,task);
  if jsonb_array_length(job->'candidates') is distinct from 12 or job#>>'{candidates,0,body}' <> '資料1'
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
  if names is distinct from array['資料11','資料10']
    then raise exception '分解で採点済みの事実と進め方の順序が違う'; end if;
  if (select count(*) from fm_related_task_memories(array[task,task],'{}',model,16)) <> 5
    or (select count(*) from fm_task_memory_links where score = 100) <> 2
    then raise exception '重複か保存した点数'; end if;
  insert into fm_tasks(id,title) values (pending,'未計算');
  reply := fm_memory_search_status(model);
  if (reply - 'tasks' - 'lastCalculatedAt' - 'lastEmbeddedAt') is distinct from
    '{"memoryCount":14,"embeddedMemoryCount":14,"taskCount":3,"embeddedTaskCount":2}'::jsonb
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
