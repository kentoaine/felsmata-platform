begin;
insert into auth.users values (md5('candidate-owner')::uuid),(md5('candidate-other')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at)
  select md5(k)::uuid,'ai-v2',now() from unnest(array['candidate-owner','candidate-other']) k;
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  select md5(k)::uuid,md5(k)::uuid,'client','資料整理AI','example.invalid','schedule context'
  from unnest(array['candidate-owner','candidate-other']) k;
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  select md5(k),md5(k)::uuid,'access',now() + interval '1 hour' from unnest(array['candidate-owner','candidate-other']) k;

do $$
declare
  token text := md5('candidate-owner');
  other_token text := md5('candidate-other');
  s uuid;
  key text;
  task_key text;
  r jsonb;
  old jsonb;
  bad jsonb;
  payload jsonb := '[
    {"topic":"research","basis":"inferred"},
    {"kind":"preference","text":"朝は集中しやすい","basis":"user_said","evidence":"朝に作業を進めると話した"},
    {"topic":"report","basis":"user_said","due_on":"2029-01-04"},
    {"topic":"outline_first","basis":"inferred"},
    {"topic":"student","basis":"user_said"},
    {"kind":"habit","text":"毎週日誌を書く","basis":"user_said","evidence":"日誌を続けていると話した"},
    {"kind":"task","text":"線画を仕上げる","basis":"user_said","evidence":"線画の担当と話した","due_on":"2029-01-02"},
    {"kind":"schedule","text":"毎週火曜日は演習","basis":"inferred","evidence":"火曜日に演習の記録がある"},
    {"kind":"habit","text":"原稿は二度読み直す","basis":"inferred","evidence":"読み直しが二度続いた"},
    {"kind":"task","text":"索引を作る","basis":"inferred","evidence":"索引がまだ空欄"},
    {"kind":"task","text":"章の順を決める","basis":"inferred","evidence":"見出しを並べ替えていた"},
    {"kind":"task","text":"最後に推敲する","basis":"inferred","evidence":"仕上げの工程が残っている"}
  ]';
  invalid jsonb := '{"error":"invalid"}';
  inactive jsonb := '{"error":"inactive"}';
  review jsonb := '{"kind":"preference","confidence":73,"structured":{"contextKind":"time",
    "context":{"startMinute":300,"endMinute":660,"weekdays":null,"stance":"suits","load":"any"}}}';
begin
  if has_function_privilege('anon','fm_mcp_share_introduction_v2(text,uuid,jsonb)','execute')
    or has_function_privilege('authenticated','fm_mcp_share_introduction_v2(text,uuid,jsonb)','execute')
    or has_function_privilege('service_role','fm_decide_introduction(uuid,text,boolean,jsonb,integer)','execute')
    then raise exception '検査を通さずに本文を渡せるか、連携先が返事できる'; end if;
  perform set_config('request.jwt.claim.sub',token,true);
  set local role authenticated;
  s := (public.fm_begin_introduction(token::uuid)->>'id')::uuid;
  if public.fm_begin_introduction(token::uuid,2)->>'id' is distinct from s::text
    or public.fm_mcp_get_introduction(token) ? 'version' then raise exception '古い端末が開いた対話の版が変わった'; end if;
  set local role service_role;
  if public.fm_mcp_share_introduction_v2(token,s,null) is distinct from invalid
    or public.fm_mcp_share_introduction_v2(token,s,payload) is distinct from invalid
    then raise exception '古い対話で文を受け取った'; end if;
  set local role authenticated;
  perform public.fm_close_introduction(s);
  r := public.fm_begin_introduction(token::uuid,2);
  s := (r->>'id')::uuid;
  if r->>'source_label' is distinct from '資料整理AI' or r->>'phase' <> 'waiting' or r->'items' <> '[]'
    or public.fm_begin_introduction(token::uuid)->>'id' is distinct from s::text
    then raise exception '接続名または対話の再開が違う'; end if;
  set local role service_role;
  if public.fm_mcp_share_introduction_v2(token,s,null) is distinct from inactive
    then raise exception '開封前に文が届いた'; end if;
  set local role anon;
  r := public.fm_mcp_get_introduction(token);
  if r - 'expires_at' is distinct from jsonb_build_object('id',s,'version',2)
    or public.fm_mcp_share_introduction(token,s,jsonb_build_array(payload->1)) is distinct from invalid
    then raise exception '接続へ余計な項目を返したか、定型用の経路が文を受け取った'; end if;
  set local role service_role;
  if public.fm_mcp_share_introduction_v2(other_token,s,payload) is distinct from inactive
    or public.fm_mcp_share_introduction_v2(token,s,null) is distinct from '{"version":2}'::jsonb
    then raise exception '接続ごとの版の検査が違う'; end if;
  for bad in select unnest(array[
    payload || jsonb_build_array(payload->0),
    jsonb_build_array((payload->1) - 'evidence'),
    jsonb_build_array((payload->1) || '{"question":"入力"}'),
    jsonb_build_array((payload->1) || '{"due_on":"2029-12-01"}'),
    jsonb_build_array((payload->6) || '{"basis":"inferred"}'),
    jsonb_build_array((payload->6) || '{"text":"心拍数の記録"}'),
    jsonb_build_array((payload->6) || '{"evidence":"連絡先 test@example.invalid"}')
  ]) loop
    if public.fm_mcp_share_introduction_v2(token,s,bad) is distinct from invalid then raise exception '不正な候補を保存した'; end if;
  end loop;
  if public.fm_mcp_share_introduction_v2(token,s,payload) is distinct from '{"received":12}'::jsonb
    or public.fm_mcp_share_introduction_v2(token,s,payload) is distinct from '{"received":12}'::jsonb
    or public.fm_mcp_share_introduction_v2(token,s,payload - 1) is distinct from '{"error":"conflict"}'::jsonb
    then raise exception '12件の受信と再送の処理が違う'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',other_token,true);
  if public.fm_read_introduction(s,2) is distinct from inactive then raise exception '他人が候補を読めた'; end if;
  perform set_config('request.jwt.claim.sub',token,true);
  r := public.fm_read_introduction(s,2);
  old := public.fm_read_introduction(s);
  key := r#>>'{items,2,key}';
  task_key := r#>>'{items,0,key}';
  if jsonb_array_length(old->'items') <> 3 or old ? 'source_label' or old::text like '%線画%'
    or old#>>'{items,0,topic}' <> 'research' or old#>>'{items,2,topic}' <> 'outline_first'
    or old#>>'{items,0,kind}' <> 'memory' or old#>>'{items,0,key}' is not null
    or public.fm_decide_introduction(s,'student',true) is distinct from invalid
    or public.fm_decide_introduction(s,key,false) is distinct from invalid
    then raise exception '旧端末に見えない候補を読めたか返事できた'; end if;
  if jsonb_array_length(r->'items') <> 12 or r#>>'{items,0,text}' is distinct from '線画を仕上げる'
    or r#>>'{items,1,key}' is distinct from 'report' or r#>>'{items,2,kind}' is distinct from 'preference'
    or r#>>'{items,2,evidence}' is distinct from '朝に作業を進めると話した'
    or r#>>'{items,2,question}' is distinct from 'どんな進め方が合っていますか？'
    or (select count(*) from jsonb_array_elements(r->'items') x where x->>'first' = 'true') <> 5
    or exists (select from public.fm_tasks) or exists (select from public.fm_memories) or exists (select from public.fm_context_items)
    then raise exception '初回の順番・対話の材料・確認前の状態が違う'; end if;
  foreach bad in array array[null::jsonb,review || '{"statement":"書き換え"}',review || '{"confidence":101}'] loop
    if public.fm_decide_introduction(s,key,true,bad,2) is distinct from invalid
      then raise exception '取り込みを経ずに記憶を保存できた'; end if;
  end loop;
  r := public.fm_decide_introduction(s,key,true,review,2);
  if r#>>'{items,2,answer}' is distinct from 'accepted' or public.fm_decide_introduction(s,key,true,null,2) is distinct from r
    or not exists (select from public.fm_context_items c join public.fm_memories m on c.memory_id = m.id
      where c.source = 'introduction' and c.status = 'accepted' and c.source_label = '資料整理AI'
        and c.evidence = '朝に作業を進めると話した' and m.source = 'introduction' and m.confirmed_at is not null
        and m.confidence = 73 and m.body = '朝は集中しやすい' and m.context_kind = 'time')
    then raise exception '文の承認が確認済みの記憶にならなかった'; end if;
  r := public.fm_decide_introduction(s,task_key,true,null,2);
  if r->>'created_task' is null or not exists (select from public.fm_tasks where title = '線画を仕上げる'
    and status = 'open' and source = 'mcp' and due_at = '2029-01-02 23:59:00+09'::timestamptz)
    then raise exception '文の仕事または締切が違う'; end if;
  for key in select x->>'topic' from jsonb_array_elements(old->'items') x loop
    old := public.fm_decide_introduction(s,key,false);
  end loop;
  if old->>'phase' is distinct from 'done' or public.fm_read_introduction(s,2)->>'phase' is distinct from 'ready'
    or (select count(*) from public.fm_memories) <> 1 then raise exception '見えない候補で旧端末が進めなくなった'; end if;
  perform public.fm_close_introduction(s);
  s := (public.fm_begin_introduction(token::uuid,2)->>'id')::uuid;
  perform public.fm_mcp_get_introduction(token);
  set local role service_role;
  perform public.fm_mcp_share_introduction_v2(token,s,jsonb_build_array(payload->7));
  set local role authenticated;
  if public.fm_read_introduction(s) - 'expires_at' is distinct from jsonb_build_object('id',s,'phase','done','items','[]'::jsonb)
    then raise exception '定型候補がない対話の旧版が不正'; end if;
  update public.fm_profiles set ai_consent_at = null, ai_consent_version = null;
  set local role service_role;
  if public.fm_mcp_share_introduction_v2(token,s,null) is distinct from inactive then raise exception '撤回後の再送が通った'; end if;
  reset role;
  if exists (select from fm_private.introduction_items where introduction_id = s) then raise exception '撤回した候補が残った'; end if;
end $$;
rollback;
select 'introduction candidates ok' as result;
