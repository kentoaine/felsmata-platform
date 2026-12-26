\set ON_ERROR_STOP on
begin;
insert into auth.users values (md5('prep-session-owner')::uuid),(md5('prep-session-other')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at)
  values (md5('prep-session-owner')::uuid,'ai-v2',now());
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  select md5(k)::uuid,md5('prep-session-owner')::uuid,k,'作業用AI','example.invalid',s from (values
    ('prep-session-write','schedule context'),('prep-session-read','schedule')
  ) grants(k,s);
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  select md5(k),md5(k)::uuid,'access',now()+interval '1 hour' from unnest(array['prep-session-read','prep-session-write']) k;

do $$
declare
  owner_id uuid := md5('prep-session-owner')::uuid;
  token text := md5('prep-session-write');
  task uuid;
  action uuid;
  stamp timestamptz;
  doc jsonb;
  saved jsonb := '{"status":"saved"}';
  both_targets jsonb := '{"title":"出典を確認する","url":"codex://threads/sample-id","command":"codex resume sample-id"}';
  invalid jsonb := '{"status":"invalid"}';
  address text;
  command text;
begin
  if has_function_privilege('anon','fm_private.preparation_session_ok(jsonb)','execute')
    or has_function_privilege('authenticated','fm_private.preparation_session_ok(jsonb)','execute')
    or has_table_privilege('anon','public.fm_task_preparations','select')
    or has_table_privilege('authenticated','public.fm_task_preparations','insert')
    then raise exception '下準備の直接操作が許可された'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  set local role authenticated;
  insert into public.fm_tasks(title) values ('図を仕上げる') returning id into task;
  insert into public.fm_task_nodes(task_id,title,is_action) values (task,'出典を選ぶ',true) returning id into action;
  select updated_at into strict stamp from public.fm_tasks where id = task;
  set local role anon;
  if public.fm_mcp_attach_preparation(md5('prep-session-read'),task,null,'資料','{}',null,both_targets)
      is distinct from '{"error":"insufficient_scope"}'::jsonb
    or public.fm_mcp_attach_preparation(token,task,action,'資料','{}',stamp-interval '1 second',both_targets)
      is distinct from '{"status":"stale"}'::jsonb then raise exception '許可か版の違いを見落とした'; end if;
  for doc in select v from (values
      ('null'::jsonb),('[]'),('{}'),('{"title":"資料"}'),('{"url":"https://example.invalid"}'),
      ('{"title":"資料","url":"https://example.invalid","extra":true}'),
      ('{"title":"資料","url":null}'),('{"title":false,"url":"https://example.invalid"}'),
      ('{"title":"資料","command":3}'),('{"title":"資料","url":"https://example.invalid","command":null}'),
      (jsonb_build_object('title',repeat('題',61),'url','https://example.invalid'))
    ) docs(v) loop
    if public.fm_mcp_attach_preparation(token,task,null,'要点','{}',null,doc) is distinct from invalid
      then raise exception '不正なセッションを保存できた'; end if;
  end loop;
  foreach address in array array['http://example.invalid','https://a@b.invalid','https://example.invalid/%0a',
    'https://example.invalid/?token=example','claude://other/id','codex://threads/','codex://threads/../run',
    'other://threads/id','javascript:alert(1)','file:///tmp/a','claude://code/a?run=1'] loop
    if public.fm_mcp_attach_preparation(token,task,null,'要点','{}',null,jsonb_build_object('title','資料','url',address))
      is distinct from invalid then raise exception '再開できない URL が通った'; end if;
  end loop;
  foreach command in array array['','echo text','codex resume a; echo bad','codex resume a|tool','codex resume a&tool',
    'codex resume a$var','codex resume a' || chr(96),'codex resume a' || chr(10) || 'next',
    'codex resume --option','grok --resume a>file','muse resume ' || repeat('a',189)] loop
    if public.fm_mcp_attach_preparation(token,task,null,'要点','{}',null,jsonb_build_object('title','資料','command',command))
      is distinct from invalid then raise exception '再開以外の命令か長さ違反を許した'; end if;
  end loop;
  for doc in select v from (values
      (both_targets),('{"title":"下書き","url":"https://example.invalid/work"}'::jsonb),
      ('{"title":"見直し","url":"claude://code/abc-123"}'),('{"title":"見直し","command":"claude --resume abc-123"}'),
      ('{"title":"見直し","command":"grok --resume sample_0"}'),('{"title":"見直し","command":"muse resume sample.0"}')
    ) docs(v) loop
    if public.fm_mcp_attach_preparation(token,task,null,'要点','{}',null,doc) is distinct from saved
      then raise exception '再開先を登録できない'; end if;
    set local role authenticated;
    if (select session from public.fm_task_preparations where task_id = task and node_id is null) is distinct from doc
      then raise exception 'タスクに付けた再開先が読めない'; end if;
    set local role anon;
  end loop;
  if public.fm_mcp_attach_preparation(token,task,action,'一歩の資料','{}',stamp,both_targets) is distinct from saved
    then raise exception '版付きの再開先を登録できない'; end if;
  if public.fm_mcp_attach_preparation(token,task,action,'別の資料','{}',stamp,null)
      is distinct from '{"status":"stale"}'::jsonb then raise exception '版付きの結果を上書きできた'; end if;
  if public.fm_mcp_attach_preparation(token,task,null,'従来の資料','{}') is distinct from saved
    then raise exception '従来の引数で保存できない'; end if;
  if public.fm_mcp_tasks(token)::text ~ 'codex://|codex resume' or public.fm_mcp_schedule(token,7)::text ~ 'codex://|codex resume'
    then raise exception 'ほかの接続に再開先が漏れた'; end if;
  set local role authenticated;
  if (select session from public.fm_task_preparations where task_id = task and node_id = action) is distinct from both_targets
    or not exists (select from public.fm_task_preparations where task_id = task and node_id is null and session is null)
    or not exists (select from public.fm_tasks where id = task and updated_at = stamp and completed_at is null)
    then raise exception '下準備の登録で版か行動が変わった、または古い再開先が残った'; end if;
  perform set_config('request.jwt.claim.sub',md5('prep-session-other')::uuid::text,true);
  if exists (select from public.fm_task_preparations where task_id = task) then raise exception '別人に再開先が見える'; end if;
end $$;
rollback;
