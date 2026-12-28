\set ON_ERROR_STOP on
begin;
do $$
begin
  if to_regprocedure('public.fm_begin_introduction(uuid)') is not null
    or to_regprocedure('public.fm_begin_introduction(uuid,integer)') is not null
    or to_regprocedure('public.fm_read_introduction(uuid,integer)') is not null
    or to_regprocedure('public.fm_mcp_share_introduction(text,uuid,jsonb)') is not null
    or to_regprocedure('public.fm_mcp_share_introduction_v2(text,uuid,jsonb)') is not null
    or to_regclass('fm_private.agent_introductions') is not null
    or to_regclass('fm_private.introduction_topics') is not null
    or to_regclass('fm_private.introduction_questions') is not null
    or to_regclass('fm_private.introduction_items') is not null
    then raise exception '以前の対話の入口か本文が残っている'; end if;
end $$;
insert into auth.users values (md5('dialogue-a')::uuid),(md5('dialogue-b')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at)
  values (md5('dialogue-a')::uuid,'ai-v2',now()),(md5('dialogue-b')::uuid,'ai-v2',now());
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  select md5(k)::uuid,md5(u)::uuid,'client','作業用AI','example.invalid',s from (values
    ('dialogue-a','dialogue-a','schedule context'),('dialogue-b','dialogue-b','schedule context'),
    ('dialogue-schedule','dialogue-a','schedule'),('dialogue-alt','dialogue-a','schedule context')
  ) g(k,u,s);
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  select md5(k),md5(k)::uuid,'access',now() + interval '1 hour'
  from unnest(array['dialogue-a','dialogue-b','dialogue-schedule','dialogue-alt']) k;

set local request.method = 'POST';
select set_config('request.jwt.claim.sub',md5('dialogue-a')::uuid::text,true);

do $$
declare
  a uuid := md5('dialogue-a')::uuid;
  b uuid := md5('dialogue-b')::uuid;
  token text := md5('dialogue-a');
  id_a uuid;
  next_id uuid;
  fact_id uuid;
  task_id uuid;
  rhythm_id uuid;
  routine_id uuid;
  created uuid;
  at_start timestamptz;
  expires timestamptz;
  session jsonb;
  first_answer jsonb;
  question jsonb;
  r jsonb;
  bad text[];
  inactive jsonb := '{"error":"inactive"}';
  invalid jsonb := '{"error":"invalid"}';
  narrow jsonb := '{"error":"insufficient_scope"}';
  dropped jsonb := '{"invalid":0,"duplicate":0}';
  role_items jsonb := '[{"text":"映像の編集を学んでいる","basis":"user_said","masked":false}]';
  task_items jsonb := '[{"text":"架空の役と字幕を確認する","basis":"user_said","masked":false,"due_on":"2028-02-29","evidence":"共同作業のメモ"},
    {"text":"参考資料をそろえる","basis":"inferred","masked":true}]';
  rhythm_items jsonb := '[{"text":"午前は集中しやすい","basis":"inferred","masked":false},
    {"text":"細かく分けて進める","basis":"user_said","masked":false}]';
  fixed jsonb := '{"weekdays":[2],"startMinute":540,"endMinute":600}';
  morning jsonb := '{"contextKind":"time","context":{"startMinute":0,"endMinute":720,"weekdays":null,"load":"any","stance":"suits"}}';
begin
  if has_function_privilege('anon','public.fm_begin_introduction(uuid,text[],boolean)','execute')
    or has_function_privilege('anon','public.fm_read_introduction(uuid)','execute')
    or has_function_privilege('anon','public.fm_mcp_answer_introduction(text,uuid,text,jsonb,jsonb)','execute')
    or has_function_privilege('authenticated','public.fm_mcp_answer_introduction(text,uuid,text,jsonb,jsonb)','execute')
    or has_function_privilege('authenticated','public.fm_expire_action_reactions()','execute')
    or exists (select from pg_proc where pronamespace = 'fm_private'::regnamespace and proname like '%dialogue%'
      and (has_function_privilege('anon',oid,'execute') or has_function_privilege('authenticated',oid,'execute')))
    then raise exception '本人用の操作か内部関数が公開された'; end if;
  set local role anon;
  if public.fm_mcp_get_introduction(token) is distinct from inactive
    or public.fm_mcp_get_introduction(md5('dialogue-schedule')) is distinct from narrow then raise exception '本人の開始前に届いた'; end if;
  set local role authenticated;
  if public.fm_begin_introduction(b,array['role'],false) is distinct from inactive
    or public.fm_begin_introduction(md5('dialogue-schedule')::uuid,array['role'],false) is distinct from narrow
    then raise exception '別人か許可外の接続で開始できた'; end if;
  for bad in select v from (values (array[]::text[]),(array['role','role']),(array['unknown']),
      (array['role',null]),(array['role','tasks','projects','routine','rhythm','tools','people','blockers','extra'])) x(v) loop
    if public.fm_begin_introduction(a,bad,false) is distinct from invalid then raise exception '指定外の質問を受理した'; end if;
  end loop;
  at_start := clock_timestamp();
  session := public.fm_begin_introduction(a,array['rhythm','role','routine','tasks','projects'],false);
  id_a := (session->>'id')::uuid;
  expires := (session->>'expires_at')::timestamptz;
  if session->>'phase' is distinct from 'waiting' or session->'turns' is distinct from '[]'::jsonb
    or session->>'client' is distinct from 'other' or session->>'source_label' is distinct from '作業用AI'
    or (expires - interval '30 minutes' between at_start and clock_timestamp()) is not true
    or public.fm_begin_introduction(a,array['tasks'],true) is distinct from session
    or public.fm_read_introduction(id_a) is distinct from session then raise exception '開始、再開、受付の期限が不正'; end if;
  perform set_config('request.jwt.claim.sub',b::text,true);
  if public.fm_read_introduction(id_a) is distinct from inactive or public.fm_close_introduction(id_a) is distinct from inactive
    then raise exception '他人が読めたか閉じられた'; end if;
  perform set_config('request.jwt.claim.sub',a::text,true);
  set local role service_role;
  if public.fm_mcp_answer_introduction(token,id_a,'role',role_items,dropped) is distinct from inactive
    then raise exception '質問を受ける前に返せた'; end if;
  set local role anon;
  question := public.fm_mcp_get_introduction(token);
  if question#>>'{question,key}' is distinct from 'role' or question->>'remaining' <> '5'
    or question#>>'{question,limit}' <> '3' or public.fm_mcp_get_introduction(token) is distinct from question
    or public.fm_mcp_get_introduction(md5('dialogue-alt')) is distinct from inactive then raise exception '問いの順番か再開先が不正'; end if;
  set local role service_role;
  if public.fm_mcp_answer_introduction(md5('dialogue-b'),id_a,'role',role_items,dropped) is distinct from inactive
    or public.fm_mcp_answer_introduction(md5('dialogue-alt'),id_a,'role',role_items,dropped) is distinct from inactive
    or public.fm_mcp_answer_introduction(token,id_a,'tasks',task_items,dropped) is distinct from
      jsonb_build_object('error','conflict','question',question->'question')
    or public.fm_mcp_answer_introduction(token,id_a,'role',task_items,dropped) is distinct from invalid
    or public.fm_mcp_answer_introduction(token,id_a,'role',task_items || task_items,dropped) is distinct from invalid
    then raise exception '接続の取り違え、順序違い、期限の誤り、件数超過を受理した'; end if;
  first_answer := public.fm_mcp_answer_introduction(token,id_a,'role',role_items,dropped);
  if first_answer#>>'{next,key}' is distinct from 'projects' or first_answer->>'remaining' <> '4'
    or public.fm_mcp_answer_introduction(token,id_a,'role',role_items,dropped) is distinct from first_answer
    or public.fm_mcp_answer_introduction(token,id_a,'role','[]',dropped)->>'error' is distinct from 'conflict'
    then raise exception '同じ回答の再送と異なる回答を区別できない'; end if;
  set local role anon;
  r := public.fm_mcp_get_introduction(token);
  if r->'question' is distinct from first_answer->'next' or r::text like '%映像%' then raise exception '再開した問いか開示範囲が不正'; end if;
  set local role authenticated;
  session := public.fm_read_introduction(id_a);
  if session->>'phase' is distinct from 'talking' or jsonb_array_length(session->'turns') <> 2
    or session#>>'{turns,0,state}' <> 'answered' or session#>>'{turns,1,state}' <> 'asked'
    or session#>'{turns,1,items}' <> '[]' or session#>>'{turns,0,items,0,text}' <> '映像の編集を学んでいる'
    then raise exception '対話中の表示が不正'; end if;
  fact_id := (session#>>'{turns,0,items,0,id}')::uuid;
  if public.fm_decide_introduction(id_a,fact_id,true,'別の文',null) is distinct from invalid
    or public.fm_decide_introduction(id_a,fact_id,true,null,morning) is distinct from invalid
    or public.fm_decide_introduction(id_a,fact_id,true,null,null)#>>'{turns,0,items,0,answer}' is distinct from 'accepted'
    or exists (select from public.fm_context_items) or exists (select from public.fm_memories) or exists (select from public.fm_tasks)
    then raise exception '端末専用の答えを書き換えたか永続化した'; end if;
  set local role service_role;
  r := public.fm_mcp_answer_introduction(token,id_a,'projects','[]','{"invalid":1,"duplicate":0}');
  if r->>'received' <> '0' or r#>>'{next,key}' is distinct from 'tasks'
    or public.fm_mcp_answer_introduction(token,id_a,'role',role_items,dropped)->>'error' is distinct from 'conflict'
    then raise exception '空の回答か一つ前より古い回答の扱いが不正'; end if;
  r := public.fm_mcp_answer_introduction(token,id_a,'tasks',task_items,dropped);
  if r->>'received' is distinct from '2' or r#>>'{next,key}' <> 'routine' then raise exception '用件を受理できない'; end if;
  perform public.fm_mcp_answer_introduction(token,id_a,'routine',
    '[{"text":"毎週月曜日の9時から10時に授業","basis":"user_said","masked":false,"evidence":"授業の記録"}]',dropped);
  at_start := clock_timestamp();
  r := public.fm_mcp_answer_introduction(token,id_a,'rhythm',rhythm_items,dropped);
  if r->'next' is distinct from 'null'::jsonb or r->>'remaining' <> '0'
    or public.fm_mcp_answer_introduction(token,id_a,'rhythm',rhythm_items,dropped) is distinct from r
    then raise exception '最後の回答を再送できない'; end if;
  set local role anon;
  if public.fm_mcp_get_introduction(token) is distinct from inactive then raise exception '終わった対話が見える'; end if;
  set local role authenticated;
  session := public.fm_read_introduction(id_a);
  if session->>'phase' is distinct from 'review' or jsonb_array_length(session->'turns') <> 5
    or ((session->>'expires_at')::timestamptz - interval '24 hours' between at_start and clock_timestamp()) is not true
    or public.fm_begin_introduction(a,array['blockers'],true) is distinct from session
    or (select count(*) from public.fm_tasks where status = 'inbox' and not decompose_failed) <> 2
    or exists (select from public.fm_tasks where status = 'open') or exists (select from public.fm_context_items)
    or session#>'{turns,2}' ? 'follow_ups' or session#>'{turns,2,items,0}' ? 'project'
    or session#>>'{turns,2,items,0,created_task}' is null
    then raise exception '判断待ちの期限・再開・保存先か従来の応答形式が不正'; end if;
  task_id := (session#>>'{turns,2,items,0,id}')::uuid;
  routine_id := (session#>>'{turns,3,items,0,id}')::uuid;
  rhythm_id := (session#>>'{turns,4,items,0,id}')::uuid;
  if public.fm_decide_introduction(id_a,task_id,true,'＊＊＊と字幕を送信する',null) is distinct from invalid
    then raise exception '端末の書き換えを許した'; end if;
  r := public.fm_decide_introduction(id_a,task_id,true,'＊＊＊と字幕を確認する',null);
  created := (r#>>'{turns,2,items,0,created_task}')::uuid;
  if created is distinct from (session#>>'{turns,2,items,0,created_task}')::uuid or r#>>'{turns,2,items,0,masked}' is distinct from 'true'
    or not exists (select from public.fm_tasks where id = created and title = '＊＊＊と字幕を確認する' and source = 'mcp'
          and due_at = '2028-02-29 23:59+09' and status = 'inbox' and not decompose_failed)
    or public.fm_decide_introduction(id_a,task_id,true,'＊＊＊と字幕を確認する',null) is distinct from r
    or public.fm_decide_introduction(id_a,task_id,false,null,null)->>'error' is distinct from 'conflict'
    or (select count(*) from public.fm_tasks) <> 2 then raise exception '題名、締切または再試行が不正'; end if;
  perform public.fm_decide_introduction(id_a,(session#>>'{turns,2,items,1,id}')::uuid,false,null,null);
  if (select count(*) from public.fm_tasks) <> 1 or not exists (select from public.fm_tasks where id = created and status = 'inbox')
    then raise exception '見送った候補以外も消えたか、見送りが反映されていない'; end if;
  perform public.fm_decide_introduction(id_a,routine_id,true,null,fixed);
  if public.fm_decide_introduction(id_a,rhythm_id,true,null,
     '{"contextKind":"place","context":{"place":"home","name":"固有名","load":"any","stance":"suits"}}') is distinct from invalid
    then raise exception '場所の名前を残せた'; end if;
  perform public.fm_decide_introduction(id_a,rhythm_id,true,null,morning);
  r := public.fm_decide_introduction(id_a,(session#>>'{turns,4,items,1,id}')::uuid,true,null,null);
  if r->>'phase' is distinct from 'done' or r#>>'{turns,2,items,1,answer}' <> 'declined'
    or (select count(*) from public.fm_context_items) <> 2 or (select count(*) from public.fm_memories) <> 1
    or exists (select from public.fm_context_items where evidence is not null or statement ~ '授業|映像|午前は|細かく|架空')
    or not exists (select from public.fm_context_items where status = 'accepted' and structured = fixed)
    or not exists (select from public.fm_memories where context_kind = 'time' and context = morning->'context' and body not like '%午前は%')
    then raise exception '計画の条件以外まで残ったか条件がない'; end if;
  if public.fm_close_introduction(id_a) is distinct from '{"closed":true}'::jsonb
    or public.fm_read_introduction(id_a) is distinct from inactive then raise exception '判断後の対話を閉じられない'; end if;
  reset role;
  if exists (select from fm_private.dialogue_items where dialogue_id = id_a) or exists (select from fm_private.dialogues where id = id_a)
    then raise exception '閉じた対話の本文が残った'; end if;
  set local role authenticated;
  update public.fm_tasks set status = 'open', title = '架空の役と字幕を確認する' where id = created;
  at_start := clock_timestamp();
  session := public.fm_begin_introduction(a,array['tasks','routine','rhythm'],true);
  next_id := (session->>'id')::uuid;
  if ((session->>'expires_at')::timestamptz - interval '24 hours' between at_start and clock_timestamp()) is not true
    then raise exception '後日受付の期限が違う'; end if;
  set local role anon;
  perform public.fm_mcp_get_introduction(token);
  set local role service_role;
  perform public.fm_mcp_answer_introduction(token,next_id,'tasks',task_items,dropped);
  perform public.fm_mcp_answer_introduction(token,next_id,'routine',role_items,dropped);
  perform public.fm_mcp_answer_introduction(token,next_id,'rhythm',rhythm_items,dropped);
  set local role authenticated;
  session := public.fm_read_introduction(next_id);
  if session#>>'{turns,0,items,0,answer}' is distinct from 'exists'
    or session#>>'{turns,0,items,0,created_task}' is not null
    or not exists (select from public.fm_tasks where id = created and status = 'open')
    or public.fm_decide_introduction(next_id,(session#>>'{turns,1,items,0,id}')::uuid,true,null,fixed)#>>'{turns,1,items,0,answer}' is distinct from 'exists'
    or public.fm_decide_introduction(next_id,(session#>>'{turns,2,items,0,id}')::uuid,true,null,morning)#>>'{turns,2,items,0,answer}' is distinct from 'exists'
    or (select count(*) from public.fm_tasks) <> 2 or (select count(*) from public.fm_context_items) <> 2
    then raise exception '既存のタスクか条件を重ねて保存した'; end if;
end $$;

reset role;
do $$
declare
  user_a uuid := md5('dialogue-a')::uuid;
  link_id uuid;
  token text := repeat(md5('new-link'),2);
  link jsonb;
  session jsonb;
  id_a uuid;
  answer jsonb := '[{"text":"図の作成","evidence":"下書きのメモ","masked":false,"basis":"user_said"}]';
  dropped jsonb := '{"invalid":0,"duplicate":0}';
  inactive jsonb := '{"error":"inactive"}';
  started timestamptz;
begin
  if not fm_private.dialogue_mask_ok('担当＊＊＊と進める','＊＊＊＊＊＊と進める')
    or not fm_private.dialogue_mask_ok('前の部分と次の部分','前＊＊＊と＊＊＊部分')
    or fm_private.dialogue_mask_ok('1','＊＊＊＊＊＊')
    or fm_private.dialogue_mask_ok('前後','前＊＊＊後')
    or fm_private.dialogue_mask_ok('確認する','確認＊＊＊する')
    or fm_private.dialogue_mask_ok('作業の予定','作業＊＊＊の締切') then raise exception '伏せ字の判定が不正'; end if;
  set local role authenticated;
  link := public.fm_mcp_issue_link('codex',token);
  link_id := (link->>'connectionId')::uuid;
  started := clock_timestamp();
  session := public.fm_begin_introduction(link_id,array['tools','blockers'],true);
  id_a := (session->>'id')::uuid;
  if session->>'phase' is distinct from 'waiting' or session->>'client' is distinct from 'codex'
    or session->>'source_label' is distinct from 'Codex'
    or ((session->>'expires_at')::timestamptz - interval '24 hours' between started and clock_timestamp()) is not true
    then raise exception '発行直後の開始か翌朝までの受付に失敗した'; end if;
  set local role anon;
  if not public.fm_mcp_auth(token) or public.fm_mcp_get_introduction(token)#>>'{question,key}' is distinct from 'blockers'
    then raise exception '有効化で対話が消えた'; end if;
  set local role service_role;
  perform public.fm_mcp_answer_introduction(token,id_a,'blockers',answer,dropped);
  reset role;
  update fm_private.dialogues set expires_at = clock_timestamp() where id = id_a;
  if public.fm_mcp_answer_introduction(token,id_a,'tools','[]',dropped) is distinct from inactive
    then raise exception '受付の期限切れでも回答を受理した'; end if;
  if public.fm_read_introduction(id_a) is distinct from inactive
    then raise exception '受付の期限切れでも対話を返した'; end if;
  if exists (select from fm_private.dialogue_items where dialogue_id = id_a)
    then raise exception '受付の期限切れで本文が残った'; end if;
  id_a := (public.fm_begin_introduction(link_id,array['tools'],false)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(token);
  perform public.fm_mcp_answer_introduction(token,id_a,'tools','[]',dropped);
  if public.fm_read_introduction(id_a)->>'phase' is distinct from 'done' then raise exception '空の答えが判断待ちになった'; end if;
  id_a := (public.fm_begin_introduction(link_id,array['tools'],false)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(token);
  perform public.fm_mcp_answer_introduction(token,id_a,'tools',answer,dropped);
  if public.fm_read_introduction(id_a)->>'phase' is distinct from 'review' then raise exception '判断待ちにならない'; end if;
  update fm_private.dialogues set expires_at = clock_timestamp() where id = id_a;
  if public.fm_read_introduction(id_a) is distinct from inactive
    then raise exception '判断の期限切れでも対話を返した'; end if;
  if exists (select from fm_private.dialogue_items where dialogue_id = id_a)
    then raise exception '判断の期限切れで本文が残った'; end if;
  id_a := (public.fm_begin_introduction(link_id,array['projects'],false)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(token);
  perform public.fm_mcp_answer_introduction(token,id_a,'projects',answer,dropped);
  update public.fm_mcp_grants set revoked_at = now() where id = link_id;
  if exists (select from fm_private.dialogue_items where dialogue_id = id_a)
    or public.fm_read_introduction(id_a) is distinct from inactive then raise exception '接続解除で本文が残った'; end if;
  link := public.fm_mcp_issue_link('muse',repeat(md5('unused-link'),2));
  link_id := (link->>'connectionId')::uuid;
  id_a := (public.fm_begin_introduction(link_id,array['projects'],false)->>'id')::uuid;
  update public.fm_mcp_grants set created_at = now() - interval '15 minutes' where id = link_id;
  if public.fm_read_introduction(id_a) is distinct from inactive then raise exception '未使用の接続が期限後に読めた'; end if;
  update fm_private.dialogues set expires_at = now() where grant_id = user_a;
  perform public.fm_expire_action_reactions();
  if exists (select from fm_private.dialogues where id = id_a) or exists (select from public.fm_mcp_grants where id = link_id)
    or exists (select from fm_private.dialogue_items) then raise exception '定期処理で期限切れの対話か未使用の鍵が残った'; end if;
  id_a := (public.fm_begin_introduction(user_a,array['projects'],false)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(md5('dialogue-a'));
  perform public.fm_mcp_answer_introduction(md5('dialogue-a'),id_a,'projects',answer,dropped);
  set local request.jwt.claims = '{"is_anonymous":true}';
  if public.fm_read_introduction(id_a) is distinct from inactive then raise exception '匿名で対話が読めた'; end if;
  set local request.jwt.claims = '{"is_anonymous":false}';
  update public.fm_profiles set ai_consent_version = null, ai_consent_at = null where user_id = user_a;
  if exists (select from fm_private.dialogue_items where dialogue_id = id_a)
    or public.fm_read_introduction(id_a) is distinct from inactive
    then raise exception '同意を取り消した後にも本文が残った'; end if;
  id_a := (public.fm_begin_introduction(user_a,array['projects'],false)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(md5('dialogue-a'));
  session := public.fm_mcp_get_introduction(md5('dialogue-a'),id_a,'projects',0,repeat('1',64));
  if session->>'limit' is distinct from '3' or session->>'ai_consent_version' is not null
    or public.fm_mcp_answer_introduction(md5('dialogue-a'),id_a,'projects',answer,dropped)->>'received' is distinct from '1'
    then raise exception '同意なしの新しい対話で外部送信を許したか、文分割した回答を受け取れない'; end if;
end $$;
rollback;

\ir introduction_inbox.sql
