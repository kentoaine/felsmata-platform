\set ON_ERROR_STOP on
begin;
insert into auth.users values (md5('introduction-matching')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at)
  values (md5('introduction-matching')::uuid,'ai-v3',now());
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  values (md5('matching')::uuid,md5('introduction-matching')::uuid,'matching','作図用AI','example.invalid','schedule context');
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  values (md5('matching'),md5('matching')::uuid,'access',now()+interval '1 hour');
set local request.method = 'POST';
select set_config('request.jwt.claim.sub',md5('introduction-matching')::uuid::text,true);

do $$
declare
  k text := md5('matching');
  sid uuid;
  candidate uuid;
  items jsonb;
  reply jsonb;
  dropped jsonb := '{"invalid":0,"duplicate":0}';
begin
  set local role authenticated;
  sid := (public.fm_begin_introduction(k::uuid,array['people','tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  perform public.fm_mcp_answer_introduction(k,sid,'people','[]',dropped);
  items := '[{"text":"資料を作る","basis":"user_said","masked":false,"project":"星図","due_on":"2028-03-04"},
    {"text":"資料を作る","basis":"user_said","masked":false,"project":"展示","due_on":"2028-03-05"}]';
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped);
  if reply#>>'{next,follow_up}' is distinct from '1' then raise exception '追加の用件を聞かなかった'; end if;
  items := '[{"text":"資料を作る","basis":"user_said","masked":false,"project":"星 図","due_on":"2028-03-06"},
    {"text":"資料を作る","basis":"user_said","masked":false,"project":"図録","due_on":"2028-03-07"}]';
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped,1,repeat(md5('additional'),2),null);
  if reply->>'remaining' is distinct from '0' or reply->>'received' is distinct from '2'
    then raise exception '深掘りが完了しなかった'; end if;
  set local role authenticated;
  items := public.fm_read_introduction(sid)#>'{turns,1,items}';
  if jsonb_array_length(items) is distinct from 3
    or (select count(distinct x->>'created_task') from jsonb_array_elements(items) x) <> 3
    or (select count(*) from public.fm_tasks) <> 3 then raise exception '別のプロジェクトの同名の用件がまとまった'; end if;
  candidate := (items#>>'{0,created_task}')::uuid;
  if items#>'{0,due_on}' is distinct from 'null'::jsonb or items#>>'{1,due_on}' is distinct from '2028-03-05'
    or items#>>'{2,due_on}' is distinct from '2028-03-07'
    or not exists (select from public.fm_tasks where id = candidate and project = '星図' and due_at is null)
    then raise exception '所属別に本回答と深掘りの締切を照合できない'; end if;
  perform public.fm_close_introduction(sid);
  sid := (public.fm_begin_introduction(k::uuid,array['tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  items := '[{"text":"資料を作る","basis":"user_said","masked":false,"project":"星図","due_on":"2028-03-04"},
    {"text":"資料を作る","basis":"user_said","masked":false,"project":"展示","due_conflict":true},
    {"text":"資料を作る","basis":"user_said","masked":false,"project":"教材","due_on":"2028-03-08"}]';
  if public.fm_mcp_answer_introduction(k,sid,'tasks',jsonb_set(items,'{0,due_conflict}','true'),dropped)->>'error'
    is distinct from 'invalid' then raise exception '締切と不一致を同時に指定できた'; end if;
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped);
  set local role authenticated;
  items := public.fm_read_introduction(sid)#>'{turns,0,items}';
  if items#>>'{0,created_task}' is distinct from candidate::text or items#>'{0,due_on}' is distinct from 'null'::jsonb
    or items#>'{1,due_on}' is distinct from 'null'::jsonb or items#>>'{2,due_on}' is distinct from '2028-03-08'
    or (select count(*) from public.fm_tasks) <> 4 then raise exception '対話を閉じた後に締切が復活したか、所属が混ざった'; end if;
  perform public.fm_close_introduction(sid);
  reset role;
  if (select count(*) from fm_private.dialogue_candidates where due_conflict) <> 2
    then raise exception '不一致を候補に残さなかった'; end if;
end $$;

do $$
declare
  k text := md5('matching');
  sid uuid;
  items jsonb;
  reply jsonb;
  dropped jsonb := '{"invalid":0,"duplicate":0}';
begin
  set local role authenticated;
  sid := (public.fm_begin_introduction(k::uuid,array['projects','people','tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  items := '[{"text":"教材制作","basis":"user_said","masked":false,"project":"星図"},
    {"text":"作図を担当","basis":"user_said","masked":false,"project":"星 図"},
    {"text":"広報を担当","basis":"user_said","masked":false,"project":"展示"}]';
  perform public.fm_mcp_answer_introduction(k,sid,'projects',items,dropped);
  perform public.fm_mcp_answer_introduction(k,sid,'people','[]',dropped);
  items := '[{"text":"表紙を描く","project":"図録","basis":"user_said","masked":false,"due_conflict":true}]';
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped);
  for n in 1..3 loop
    if (reply#>>'{next,follow_up}')::int is distinct from n
      or coalesce(position((array['「星図」','ここまでに出ていない','「展示」'])[n] in reply#>>'{next,text}'),0) = 0
      then raise exception '深掘りが所属ごとに1回になっていないか、通話で聞く締切を再度聞いた %',n; end if;
    reply := public.fm_mcp_answer_introduction(k,sid,'tasks','[]',dropped,n,repeat(md5('answer-'||n),2),null);
  end loop;
  if reply->>'remaining' is distinct from '0' then raise exception '3問以内に深掘りが終わらなかった'; end if;
  set local role authenticated;
  perform public.fm_close_introduction(sid);
  sid := (public.fm_begin_introduction(k::uuid,array['people','tasks'],false)->>'id')::uuid;
  set local role anon;
  perform public.fm_mcp_get_introduction(k);
  set local role service_role;
  perform public.fm_mcp_answer_introduction(k,sid,'people','[]',dropped);
  items := '[{"text":"原稿を書く","project":"星図","basis":"user_said","masked":false},
    {"text":"原稿を書く","project":"展示","basis":"user_said","masked":false},
    {"text":"便箋を買う","basis":"user_said","masked":false,"due_on":"2028-03-03"}]';
  reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped);
  for n in 1..2 loop
    if coalesce(position((array['星図','展示'])[n] in reply#>>'{next,text}'),0) = 0
      then raise exception '同じ題名の締切の問いを所属で区別できない'; end if;
    items := jsonb_build_array(jsonb_build_object('text','原稿を書く','basis','user_said','masked',false,'due_on','2028-03-0'||n));
    reply := public.fm_mcp_answer_introduction(k,sid,'tasks',items,dropped,n,repeat(md5('due-'||n),2),null);
  end loop;
  set local role authenticated;
  items := public.fm_read_introduction(sid)#>'{turns,1,items}';
  if items#>>'{0,due_on}' is distinct from '2028-03-01' or items#>>'{1,due_on}' is distinct from '2028-03-02'
    then raise exception '同じ題名の締切の答えが所属とずれた'; end if;
  reset role;
end $$;

do $$
declare
  u uuid := md5('introduction-matching')::uuid;
  k text := md5('matching');
  model_name text := 'sarashina3-embedding';
  titles text[] := array(select '原稿'||i from generate_series(1,10) i) || array['書類を編集する','入場券を印刷する'];
  reply jsonb;
begin
  insert into public.fm_tasks(user_id,title,status) select u,'検討課題'||i,'open' from generate_series(1,144) i;
  insert into public.fm_tasks(user_id,title,status) values (u,'書類を編集する。','open'), (u,'入場券を印刷する。','open');
  insert into public.fm_query_embeddings(user_id,text_hash,model,embedding)
    select u,fm_private.task_query_hash(title),model_name,array[1] || array_fill(0,array[1535])
    from (select '検討課題'||i title from generate_series(1,120) i union all select unnest(titles[11:12])) t;
  set local role anon;
  if public.fm_mcp_proposal_context(k,model_name,titles || array['別の用件']) is not null
    then raise exception '13件目の照合を許した'; end if;
  reply := public.fm_mcp_proposal_context(k,model_name,titles);
  if jsonb_array_length(reply->'titles') is distinct from 116 or jsonb_array_length(reply->'cached') is distinct from 102
    or not (reply->'titles' ?& array['書類を編集する。','入場券を印刷する。'])
    then raise exception '11、12件目の類似検索、キャッシュの参照か128件の上限が不正'; end if;
  reset role;
  if exists (select from unnest(titles[11:12]) title where not exists (
    select from jsonb_array_elements(reply->'cached') c where c->>'text_hash' = fm_private.task_query_hash(title)))
    then raise exception '最後の2件のキャッシュを引かなかった'; end if;
end $$;
do $$
declare
  u uuid := md5('introduction-matching')::uuid;
begin
  insert into public.fm_tasks(user_id,title,status,project) values (u,'来場者むけ案内文を韓国語に訳す','inbox','展示');
  if fm_private.mcp_title_match(u,'来場者むけ案内文を英語に訳す',null,'展示') is not null
    or fm_private.mcp_title_match(u,'来場者むけ案内文を韓国語に訳す',null,'展示') is null
    then raise exception '同じ所属の別言語の翻訳を区別できない'; end if;
end $$;
rollback;
