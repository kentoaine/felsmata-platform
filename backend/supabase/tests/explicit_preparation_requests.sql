begin;
insert into auth.users values (md5('queue-owner')::uuid), (md5('queue-other')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope)
select md5(k)::uuid, md5(u)::uuid, k, '資料の準備', 'example.invalid', s from (values
  ('queue-read','queue-owner','schedule'), ('queue-write','queue-owner','schedule context'),
  ('queue-another','queue-other','schedule context')
) as grants(k,u,s);
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
select md5(k), md5(k)::uuid, 'access', now() + interval '1 hour' from unnest(array['queue-read','queue-write','queue-another']) k;
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
values (md5('queue-expired'), md5('queue-write')::uuid, 'access', now() - interval '1 second');
insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at)
values (md5('queue-other')::uuid, 'ai-v2', now());

do $$
declare
  owner_id uuid := md5('queue-owner')::uuid;
  token text := md5('queue-write');
  view_token text := md5('queue-read');
  other_token text := md5('queue-another');
  t uuid; later uuid; parent uuid; nested uuid; a uuid; b uuid; c uuid; sibling uuid;
  stamp timestamptz; previous timestamptz; later_stamp timestamptz;
  fixed timestamptz := now() + interval '3 days';
  due timestamptz := now() + interval '5 days';
  r jsonb; receipts jsonb; first_read timestamptz;
begin
  if has_function_privilege('anon','public.fm_set_preparation_request(uuid,uuid,timestamptz,boolean)','execute')
    then raise exception '匿名の依頼経路がある'; end if;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  set local role authenticated;
  insert into public.fm_tasks(title) values ('期限なし') returning id into t;
  insert into public.fm_tasks(title,planned_at,due_at) values ('先の作業',fixed,due) returning id into later;
  insert into public.fm_task_nodes(task_id,title,is_action,done_criteria)
    values (t,'資料',false,'資料が揃う') returning id into parent;
  insert into public.fm_task_nodes(task_id,parent_id,title,is_action,done_criteria)
    values (t,parent,'構成',false,'順番が決まる') returning id into nested;
  insert into public.fm_task_nodes(task_id,parent_id,title,is_action)
    values (t,nested,'一歩目',true) returning id into a;
  insert into public.fm_task_nodes(task_id,parent_id,title,is_action,position,ai_assist,origin)
    values (t,nested,'二歩目',true,1,'none','ai') returning id into b;
  insert into public.fm_task_nodes(task_id,parent_id,title,is_action,position,ai_assist)
    values (t,parent,'依頼しない兄弟',true,2,'prep') returning id into sibling;
  insert into public.fm_task_nodes(task_id,title,is_action,minutes,minutes_source,ai_assist,progress_percent)
    values (later,'下調べ',true,80,'stated','prep',25) returning id into c;
  update public.fm_task_nodes set after_ids = '{}' where id = a;
  update public.fm_task_nodes set after_ids = array[a], minutes = 35, minutes_source = 'stated', place = 'home' where id = b;
  update public.fm_task_nodes set after_ids = array[b] where id = sibling;
  select updated_at into strict stamp from public.fm_tasks where id = t;
  select updated_at into strict later_stamp from public.fm_tasks where id = later;
  begin
    insert into public.fm_task_nodes(task_id,title,is_action,prep_requested,ai_assist) values (t,'直接登録',true,true,'prep');
    raise exception '本人確認を通さず依頼付きで行動を作れた';
  exception when insufficient_privilege then null; end;
  begin
    update public.fm_task_nodes set prep_requested = true, ai_assist = 'prep' where id = a;
    raise exception '同意の確認を通さず直接依頼を書けた';
  exception when insufficient_privilege then null; end;
  if public.fm_set_preparation_request(t,a,stamp,true) is distinct from 'ai_consent_required'
    then raise exception '本人の同意なしに依頼した'; end if;
  insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at) values (owner_id,'ai-v2',now());
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  begin
    perform public.fm_set_preparation_request(t,a,stamp,true);
    raise exception '匿名の本人として依頼できた';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{}',true);
  perform set_config('request.jwt.claim.sub',md5('queue-other')::uuid::text,true);
  if public.fm_set_preparation_request(t,a,stamp,true) is distinct from 'node_not_found'
    then raise exception '別人が依頼できた'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  if public.fm_set_preparation_request(t,parent,stamp,true) is distinct from 'node_not_found'
    or public.fm_set_preparation_request(t,c,stamp,true) is distinct from 'node_not_found'
    or public.fm_set_preparation_request(t,a,stamp,null) is distinct from 'task_changed'
    then raise exception '無効な対象や値を受理した'; end if;
  if public.fm_set_preparation_request(t,a,stamp,true) is distinct from 'saved'
    or public.fm_set_preparation_request(later,c,later_stamp,true) is distinct from 'saved'
    then raise exception '時刻を指定せずに依頼できない'; end if;
  if public.fm_set_preparation_request(t,b,stamp,true) is distinct from 'task_changed'
    then raise exception '古い版で別の一歩に依頼できた'; end if;
  select updated_at into strict stamp from public.fm_tasks where id = t;
  if public.fm_set_preparation_request(t,a,stamp,true) is distinct from 'saved'
    then raise exception '再送できない'; end if;
  if not exists (select from public.fm_tasks where id = t and updated_at = stamp and planned_at is null and due_at is null)
    then raise exception '再送で時刻や版が変わった'; end if;
  if public.fm_set_preparation_request(t,b,stamp,true) is distinct from 'saved'
    then raise exception '二歩目の依頼に失敗した'; end if;
  if not exists (select from public.fm_task_nodes where id = b and origin = 'user' and prep_requested and ai_assist = 'prep')
    or not exists (select from public.fm_task_nodes where id = a and prep_requested and ai_assist = 'prep' and minutes is null)
    or not exists (select from public.fm_task_steps where id = a and done_at is null and minutes = 25)
    then raise exception '手入力・見積もり前・旧版の一歩を保持できない'; end if;
  select updated_at into strict stamp from public.fm_tasks where id = t;
  select updated_at into strict later_stamp from public.fm_tasks where id = later;
  set local role anon;
  if public.fm_mcp_requested_preparations(view_token) is distinct from '{"error":"insufficient_scope"}'::jsonb
    or public.fm_mcp_requested_preparations(other_token) is distinct from '[]'::jsonb
    or public.fm_mcp_tasks(view_token)::text ~ 'prep_requested|prep_original'
    or public.fm_mcp_schedule(token,7)->'preparations' is distinct from '[]'::jsonb
    then raise exception '旧版・別人・従来の時間割に依頼が漏れた'; end if;
  begin
    perform public.fm_mcp_requested_preparations(md5('queue-expired'));
    raise exception '期限切れの接続で依頼を読めた';
  exception when sqlstate '28000' then null; end;
  r := public.fm_mcp_tasks(view_token);
  if r#>'{1,nodes,2,after}' is distinct from '[]'::jsonb or r#>'{1,nodes,3,after}' is distinct from to_jsonb(array[a])
    or r#>>'{1,nodes,3,ai_assist}' is distinct from 'prep' or r#>>'{1,nodes,3,minutes}' is distinct from '35'
    or r#>>'{1,steps,1,minutes}' is distinct from '25' or (r#>'{1,nodes,0}') ?| array['minutes','ai_assist','after']
    or (r#>'{0,nodes,0}') ? 'after' or r::text ~ 'place|home|minutes_source|after_ids|received_at|prep_requested'
    then raise exception '全件で行動の分数・下準備・順序と旧版の一歩を守れない'; end if;
  r := public.fm_mcp_requested_preparations(token);
  if jsonb_array_length(r) is distinct from 2 or r#>>'{0,id}' is distinct from later::text
    or (r#>>'{0,updated_at}')::timestamptz is distinct from later_stamp or r#>>'{1,id}' is distinct from t::text
    or (r#>>'{1,updated_at}')::timestamptz is distinct from stamp or jsonb_array_length(r#>'{1,nodes}') is distinct from 4
    or r#>>'{1,nodes,0,id}' is distinct from parent::text or r#>>'{1,nodes,1,id}' is distinct from nested::text
    or (r#>'{1,nodes,0}') ? 'prep_requested' or r#>>'{1,nodes,2,id}' is distinct from a::text
    or r#>>'{1,nodes,3,id}' is distinct from b::text or (r#>'{1,nodes,2,prep_requested}') is distinct from 'true'::jsonb
    or (r#>'{1,nodes,3,prep_requested}') is distinct from 'true'::jsonb
    or r#>>'{0,nodes,0,minutes}' is distinct from '80' or r#>>'{0,nodes,0,ai_assist}' is distinct from 'prep'
    or r#>'{1,nodes,3,after}' is distinct from to_jsonb(array[a]) or (r#>'{1,nodes,2}') ? 'minutes'
    or r::text ~ '依頼しない兄弟|user_id|planned_at|steps|progress_percent|minutes_source|place|origin|ordinal|received_at'
    then raise exception '複数の依頼と親の範囲、順序または版が違う'; end if;
  r := public.fm_mcp_preparation_target(token,b,null);
  if jsonb_array_length(r#>'{0,nodes}') is distinct from 3 or (r#>>'{0,updated_at}')::timestamptz is distinct from stamp
    or r#>>'{0,nodes,2,id}' is distinct from b::text or r#>'{0,nodes,2,prep_requested}' is distinct from 'true'::jsonb
    or (r#>'{0,nodes,0}') ? 'prep_requested' or (r#>'{0,nodes,1}') ? 'prep_requested'
    or r#>>'{0,nodes,2,minutes}' is distinct from '35' or r#>>'{0,nodes,2,ai_assist}' is distinct from 'prep'
    or (r->0) ? 'prep_requested' or r::text like '%' || a::text || '%'
    or r::text ~ '一歩目|prep_original_assist|user_id|after|minutes_source|place|received_at'
    then raise exception '保存直前に依頼した一歩だけを照合できない'; end if;
  receipts := jsonb_build_array(jsonb_build_object('id',a,'updated_at',stamp),jsonb_build_object('id',b,'updated_at',stamp));
  reset role;
  if has_column_privilege('anon','public.fm_preparation_receipts','node_id','select')
    or has_column_privilege('authenticated','public.fm_preparation_receipts','received_at','select')
    or has_table_privilege('authenticated','public.fm_preparation_receipts','insert')
    or has_function_privilege('anon','fm_private.list_task_nodes(uuid,uuid,uuid[],boolean)','execute')
    then raise exception '接続や本人の確認を通さず受領記録を操作できる'; end if;
  set local role anon;
  if public.fm_mcp_received_preparations(view_token,receipts) <> '{"error":"insufficient_scope"}'::jsonb
    or public.fm_mcp_received_preparations(other_token,receipts) <> 'false'::jsonb
    or public.fm_mcp_received_preparations(token,jsonb_set(receipts,'{1,id}',to_jsonb(sibling))) <> 'false'::jsonb
    or public.fm_mcp_received_preparations(token,jsonb_set(receipts,'{1,updated_at}',to_jsonb(stamp - interval '1 second'))) <> 'false'::jsonb
    or public.fm_mcp_received_preparations(token,'[{"id":"invalid"}]') <> 'false'::jsonb
    then raise exception '許可や依頼、版の異なる行動を受け取れた'; end if;
  reset role;
  if exists (select from public.fm_preparation_receipts where task_id in (t,later))
    then raise exception '一覧を返す前に依頼が届いている'; end if;
  set local role anon;
  if public.fm_mcp_received_preparations(token,receipts) is distinct from 'true'::jsonb
    then raise exception '依頼を読んだ時刻を記録できない'; end if;
  reset role;
  select received_at into strict first_read from public.fm_preparation_receipts where node_id = a;
  if public.fm_mcp_received_preparations(token,receipts) is distinct from 'true'::jsonb
    or (select received_at from public.fm_preparation_receipts where node_id = a) is distinct from first_read
    or not exists (select from public.fm_tasks where id = t and updated_at = stamp)
    then raise exception '再読で最初の受領時刻やタスクの版が変わった'; end if;
  set local role authenticated;
  if (select count(node_id) from public.fm_preparation_receipts where task_id = t) <> 2
    then raise exception '本人の受け取り記録を読めない'; end if;
  perform set_config('request.jwt.claim.sub',md5('queue-other')::uuid::text,true);
  if exists (select node_id from public.fm_preparation_receipts where task_id = t)
    then raise exception '他人の受け取り記録が読める'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  set local role anon;
  if public.fm_mcp_attach_preparation(token,t,a,'版なし','{}')->>'status' is distinct from 'stale'
    or public.fm_mcp_attach_preparation(other_token,t,a,'別人','{}',stamp)->>'status' is distinct from 'not_found'
    then raise exception '依頼の版か所有者の確認がない'; end if;

  set local role authenticated;
  update public.fm_profiles set ai_consent_version = null, ai_consent_at = null where user_id = owner_id;
  if public.fm_mcp_preparation_target(token,b,null)::text ~ 'prep_requested'
    then raise exception '同意を取り消した後の指定読取りに依頼が残った'; end if;
  if public.fm_mcp_requested_preparations(token) is distinct from '[]'::jsonb
    or public.fm_mcp_received_preparations(token,receipts) is distinct from 'false'::jsonb
    or public.fm_mcp_attach_preparation(token,t,a,'同意取消後','{}',stamp)->>'status' is distinct from 'stale'
    then raise exception '同意の取り消し後も依頼を利用できた'; end if;
  update public.fm_profiles set ai_consent_version = 'ai-v2', ai_consent_at = now() where user_id = owner_id;
  if public.fm_edit_task_node(t,a,stamp,'{"progress_percent":50}') is not true
    then raise exception '途中の進捗を記録できない'; end if;
  if public.fm_mcp_attach_preparation(token,t,a,'古い資料','{}',stamp)->>'status' is distinct from 'stale'
    then raise exception '途中の記録より前の版を受け付けた'; end if;
  select updated_at into strict stamp from public.fm_tasks where id = t;
  if public.fm_mcp_attach_preparation(token,t,a,'本人が選んだ要点','{}',stamp)->>'status' is distinct from 'saved'
    then raise exception '現在の版で保存できない'; end if;
  if public.fm_mcp_attach_preparation(token,t,a,'遅れた資料','{}',stamp)->>'status' is distinct from 'stale'
    or public.fm_mcp_attach_preparation(token,t,a,'遅れた旧版','{}')->>'status' is distinct from 'stale'
    or public.fm_set_preparation_request(t,a,stamp,false) is distinct from 'task_changed'
    or not exists (select from public.fm_task_preparations where node_id = a and summary = '本人が選んだ要点')
    or not exists (select from public.fm_task_nodes where id = a and prep_requested and done_at is null and progress_percent = 50)
    then raise exception '資料受領で本人の進捗や受領済みの内容が変わった'; end if;
  r := public.fm_mcp_requested_preparations(token);
  if jsonb_array_length(r#>'{1,nodes}') is distinct from 3 or r#>>'{1,nodes,2,id}' is distinct from b::text
    or r::text ~ '一歩目|本人が選んだ要点' then raise exception '受領後の依頼が残るか未着の依頼まで消えた'; end if;
  if public.fm_set_preparation_request(t,b,stamp,false) is distinct from 'saved'
    then raise exception '二歩目の依頼を取り消せない'; end if;
  if exists (select node_id from public.fm_preparation_receipts where node_id = b)
    or not exists (select node_id from public.fm_preparation_receipts where node_id = a)
    or public.fm_mcp_received_preparations(token,receipts) is distinct from 'false'::jsonb
    or public.fm_mcp_preparation_target(token,b,null)::text ~ 'prep_requested'
    then raise exception '依頼を取り消した後の指定読取りに依頼が残った'; end if;
  if not exists (select from public.fm_task_nodes where id = b and not prep_requested and ai_assist = 'none')
    or public.fm_mcp_attach_preparation(token,t,b,'取消後','{}',stamp)->>'status' is distinct from 'stale'
    or public.fm_mcp_attach_preparation(token,t,b,'版なし','{}')->>'status' is distinct from 'stale'
    then raise exception '取消後の行動を以前の状態に戻せない'; end if;
  select updated_at into strict stamp from public.fm_tasks where id = t;
  if public.fm_set_preparation_request(t,b,stamp,true) is distinct from 'saved' then raise exception '再依頼できない'; end if;
  select updated_at into strict stamp from public.fm_tasks where id = t;
  if exists (select node_id from public.fm_preparation_receipts where node_id = b)
    or public.fm_mcp_received_preparations(token,receipts) is distinct from 'false'::jsonb
    then raise exception '再依頼が前回の受け取り記録を引き継いだ'; end if;
  if public.fm_edit_task_node(t,b,stamp,jsonb_build_object('done_at',now(),'plan_date',current_date)) is not true
    then raise exception '依頼中の行動を完了できない'; end if;
  if jsonb_array_length(public.fm_mcp_requested_preparations(token)) is distinct from 1
    or public.fm_mcp_attach_preparation(token,t,b,'完了後','{}',stamp)->>'status' is distinct from 'not_found'
    then raise exception '完了後も依頼できる'; end if;
  r := public.fm_mcp_preparation_target(token,sibling,null);
  stamp := (r#>>'{0,updated_at}')::timestamptz;
  if public.fm_mcp_attach_preparation(token,t,sibling,'選んだ資料','{}',stamp)->>'status' is distinct from 'saved'
    then raise exception '一歩を指定した依頼の資料を受け取れない'; end if;
  if public.fm_mcp_attach_preparation(token,t,sibling,'後着の旧版','{}')->>'status' is distinct from 'stale'
    then raise exception '版を指定して受け取った資料を旧版で上書きできた'; end if;
  update public.fm_tasks set status = 'inbox' where id = later;
  if public.fm_mcp_requested_preparations(token) is distinct from '[]'::jsonb
    then raise exception '受け入れ前のタスクが依頼に出た'; end if;
  update public.fm_tasks set status = 'open' where id = later;
  select updated_at into strict later_stamp from public.fm_tasks where id = later;
  update public.fm_mcp_grants set revoked_at = now() where id = md5('queue-write')::uuid;
  begin
    perform public.fm_mcp_requested_preparations(token);
    raise exception '解除後の接続で依頼が見える';
  exception when sqlstate '28000' then null; end;
  if public.fm_set_preparation_request(later,c,later_stamp,false) is distinct from 'saved'
    then raise exception '接続解除後に本人が依頼を取り消せない'; end if;
  select updated_at into strict previous from public.fm_tasks where id = later and planned_at = fixed and due_at = due;
  if public.fm_set_preparation_request(later,c,previous,false) is distinct from 'saved'
    then raise exception '解除を再送できない'; end if;
  if not exists (select from public.fm_tasks where id = later and updated_at = previous)
    or public.fm_set_preparation_request(later,c,previous,true) is distinct from 'preparation_connection_required'
    or not exists (select from public.fm_task_nodes where id = c and ai_assist = 'prep' and not prep_requested
      and progress_percent = 25 and minutes = 80 and minutes_source = 'stated' and done_at is null)
    then raise exception '再送で版や見積もりが変わったか古い接続で再依頼できた'; end if;
end $$;
rollback;

create extension if not exists dblink;
insert into auth.users values (md5('queue-race')::uuid);
insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at) values (md5('queue-race')::uuid,'ai-v2',now());
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope,last_used_at)
  values (md5('queue-race-grant')::uuid,md5('queue-race')::uuid,'race','資料の準備','example.invalid','schedule context',now());
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  values (md5('queue-race-grant'),md5('queue-race-grant')::uuid,'access',now() + interval '1 hour');
insert into public.fm_tasks(id,user_id,title)
  select md5('queue-task-'||i)::uuid,md5('queue-race')::uuid,'作業' from generate_series(1,4) i;
insert into public.fm_task_nodes(id,user_id,task_id,title,is_action)
  select md5('queue-action-'||i)::uuid,md5('queue-race')::uuid,md5('queue-task-'||i)::uuid,'手入力',true from generate_series(1,4) i;

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'),current_database(),session_user);
  owner_pid int; mcp_pid int;
  t uuid; a uuid; stamp timestamptz; deadline timestamptz;
  first_sql text; second_sql text; received text;
  token text := md5('queue-race-grant');
begin
  perform dblink_connect('owner',conn);
  perform dblink_connect('mcp',conn);
  select pid into strict owner_pid from dblink('owner','select pg_backend_pid()') as s(pid int);
  select pid into strict mcp_pid from dblink('mcp','select pg_backend_pid()') as s(pid int);
  perform dblink_exec('owner',format('set role authenticated; set request.jwt.claim.sub = %L',md5('queue-race')::uuid));
  perform dblink_exec('mcp','set role anon; set statement_timeout = ''15s''');
  for i in 1..4 loop
    t := md5('queue-task-'||i)::uuid;
    a := md5('queue-action-'||i)::uuid;
    select updated_at into strict stamp from public.fm_tasks where id = t;
    select result into strict received from dblink('owner',
      format('select fm_set_preparation_request(%L,%L,%L,true)',t,a,stamp)) as s(result text);
    if received is distinct from 'saved' then raise exception '競合前の依頼を保存できない'; end if;
    select updated_at into strict stamp from public.fm_tasks where id = t;
    second_sql := format('select fm_mcp_attach_preparation(%L,%L,%L,''後着'',''{}'',%L)->>''status''',token,t,a,stamp);
    case i
      when 1 then first_sql := format('select fm_set_preparation_request(%L,%L,%L,false)',t,a,stamp);
      when 2 then first_sql := format('update fm_tasks set title = ''変更'' where id = %L returning id',t);
      when 3 then first_sql := format('select fm_mcp_attach_preparation(%L,%L,%L,''先着'',''{}'',%L)',token,t,a,stamp);
      when 4 then first_sql := 'update fm_profiles set ai_consent_version = null, ai_consent_at = null returning user_id';
    end case;
    perform dblink_exec('owner','begin');
    perform from dblink('owner',first_sql) as s(result text);
    perform dblink_send_query('mcp',second_sql);
    deadline := clock_timestamp() + interval '8 seconds';
    while not owner_pid = any(pg_blocking_pids(mcp_pid)) loop
      if clock_timestamp() > deadline then raise exception '競合 % で先の更新を待たなかった',i; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('owner','commit');
    select result into strict received from dblink_get_result('mcp') as s(result text);
    perform from dblink_get_result('mcp') as s(result text);
    if received is distinct from 'stale' or (select summary from public.fm_task_preparations where node_id = a)
      is distinct from (case when i = 3 then '先着' end)
      then raise exception '競合 % で後から届いた資料が保存された',i; end if;
    if i = 1 and not exists (select from public.fm_task_nodes where id = a and ai_assist is null and not prep_requested)
      then raise exception '依頼を取り消しても手入力の一歩が準備候補に残った'; end if;
  end loop;
  perform dblink_disconnect('owner');
  perform dblink_disconnect('mcp');
end $$;
delete from auth.users where id = md5('queue-race')::uuid;
