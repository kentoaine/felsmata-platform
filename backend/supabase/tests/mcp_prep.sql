\set ON_ERROR_STOP on
begin;

insert into auth.users values (md5('prep-owner')::uuid), (md5('prep-other')::uuid);
create function pg_temp.h(text) returns text language sql as $$ select encode(sha256(convert_to($1,'UTF8')), 'hex') $$;

do $$
declare
  owner_id uuid := md5('prep-owner')::uuid;
  redirect text := 'https://agent.example.invalid/callback';
  req uuid;
  res jsonb;
  client text;
begin
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  foreach client in array array['old', 'basic', 'enabled'] loop
    set local role authenticated;
    perform public.fm_mcp_pairing_offer(pg_temp.h(client));
    set local role anon;
    req := public.fm_oauth_begin(client, '下調べの確認', redirect, repeat('a',43), null, 'schedule');
    perform public.fm_oauth_approve(req, pg_temp.h('wrong'), pg_temp.h('code-' || client), true);
    res := case when client = 'old' then public.fm_oauth_approve(req, pg_temp.h(client), pg_temp.h('code-' || client))
                else public.fm_oauth_approve(req, pg_temp.h(client), pg_temp.h('code-' || client), client = 'enabled') end;
    if not res @> '{"status":"ok","repeat":false}' then raise exception '認可に失敗した'; end if;
    res := public.fm_oauth_approve(req, pg_temp.h(client), pg_temp.h('code-' || client), client <> 'enabled');
    if not res @> '{"status":"ok","repeat":true}' then raise exception '認可の再送に失敗した'; end if;
    res := public.fm_oauth_exchange(pg_temp.h('code-' || client), client, redirect, repeat('a',43),
                                   pg_temp.h('access-' || client), pg_temp.h('refresh-' || client));
    if res->>'scope' is distinct from 'schedule' then raise exception 'トークンを発行できない'; end if;
    res := public.fm_oauth_refresh(pg_temp.h('refresh-' || client), client, pg_temp.h(client), pg_temp.h('next-' || client));
    if res->>'scope' is distinct from 'schedule' then raise exception '接続を更新できない'; end if;
    set local role authenticated;
    if (select prep_enabled from public.fm_mcp_grants where client_id = client) is distinct from (client = 'enabled')
      then raise exception '再送・更新で下調べの許可が変わった'; end if;
  end loop;
  begin
    update public.fm_mcp_grants set prep_enabled = true where client_id = 'old';
    raise exception '直接の更新で権限を増やせた';
  exception when insufficient_privilege then null; end;
  reset role;
end
$$;

do $$
declare
  u uuid := md5('prep-owner')::uuid;
  task uuid := md5('prep-task')::uuid;
  second uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  inbox uuid := gen_random_uuid();
  done uuid := gen_random_uuid();
  root uuid := gen_random_uuid();
  action uuid := gen_random_uuid();
  finished uuid := gen_random_uuid();
  unrelated uuid := gen_random_uuid();
  token text := pg_temp.h('enabled');
  basic text;
  links jsonb := '[{"title":"授業の資料","url":"https://lab.example.invalid/guide"}]';
  ref jsonb := '{"kind":"document","label":"授業の案内","excerpt":"図を一つ入れる","url":"https://lab.example.invalid/notice"}';
  invalid jsonb;
  result jsonb;
  target uuid;
  since timestamptz;
  task_version timestamptz;
begin
  insert into public.fm_tasks(id,user_id,title,goal,status,due_at) values
    (task,u,'英語のスライド','発表で使える状態にする','open',now() + interval '1 day'),
    (second,u,'目次の整理','','open',null),
    (inbox,u,'未確認の候補','','inbox',null),
    (done,u,'提出済みの資料','','done',null),
    (other,md5('prep-other')::uuid,'別の人の発表','','open',null);
  insert into public.fm_task_nodes(id,user_id,task_id,parent_id,title,done_criteria,is_action,position,done_at) values
    (root,u,task,null,'図を用意する','図を載せた',false,0,null),
    (finished,u,task,root,'出典を確認する',null,true,0,now()),
    (action,u,task,root,'図を描く',null,true,9,null),
    (gen_random_uuid(),u,task,root,'見出しを付ける',null,true,10,null),
    (unrelated,u,second,null,'見出しを選ぶ',null,true,0,null);
  insert into public.fm_task_origins values (task,ref->>'kind',ref->>'label',ref->>'excerpt',ref->>'url');
  select updated_at into task_version from public.fm_tasks where id = task;

  set local role anon;
  begin
    perform public.fm_mcp_save_prep(pg_temp.h('unknown'),task,null,'要点','[]');
    raise exception '無効なトークンで保存できた';
  exception when invalid_authorization_specification then null; end;
  begin
    perform count(*) from public.fm_task_preps;
    raise exception '匿名で下調べを読めた';
  exception when insufficient_privilege then null; end;
  foreach basic in array array[pg_temp.h('old'), pg_temp.h('basic')] loop
    if public.fm_mcp_save_prep(basic,task,null,'要点','[]') <> '{"status":"consent_required"}'
      or public.fm_mcp_tasks(basic)->0 ?| array['origin','preps']
      then raise exception '未許可の接続で下調べを使えた'; end if;
  end loop;
  foreach target in array array[other,inbox,done,gen_random_uuid()] loop
    if public.fm_mcp_save_prep(token,target,null,'要点','[]') <> '{"status":"not_found"}'
      then raise exception '本人の未完了タスク以外を対象にできた'; end if;
  end loop;
  foreach target in array array[root,finished,unrelated,gen_random_uuid()] loop
    if public.fm_mcp_save_prep(token,task,target,'要点','[]') <> '{"status":"not_found"}'
      then raise exception '同じタスクの未完了行動以外を対象にできた'; end if;
  end loop;

  for invalid in select value from jsonb_array_elements(jsonb_build_array(
    null, '{}', '[1]'::jsonb, '[null]'::jsonb, '[{"title":"資料"}]'::jsonb,
    links || links || links || links || links || links,
    jsonb_set(links,'{0,title}',to_jsonb(repeat('資',81))), jsonb_set(links,'{0,title}','"体調の推測"'),
    jsonb_set(links,'{0,url}','"http://lab.example.invalid"'), jsonb_set(links,'{0,url}','"https://@lab.example.invalid"'),
    jsonb_set(links,'{0,extra}','"非公開"')
  )) loop
    if public.fm_mcp_save_prep(token,task,null,'要点',invalid) <> '{"status":"invalid"}'
      then raise exception '不正な資料のリンクが通った'; end if;
  end loop;
  if public.fm_mcp_save_prep(token,task,null,repeat('あ',1201),links) <> '{"status":"invalid"}'
    or public.fm_mcp_save_prep(token,task,null,'脈 拍の記録',links) <> '{"status":"invalid"}'
    or public.fm_mcp_save_prep(token,task,null,'　',links) <> '{"status":"invalid"}'
    or public.fm_mcp_save_prep(token,task,null,E'改\n行',links) <> '{"status":"invalid"}'
    then raise exception '不正な要点が通った'; end if;

  since := (public.fm_mcp_schedule(token)->>'server_time')::timestamptz;
  result := public.fm_mcp_save_prep(token,task,null,repeat('資',1200),links || links || links || links || links);
  if not result @> jsonb_build_object('status','saved','task_id',task,'node_id',null)
    or (result->>'updated_at')::timestamptz <= since or result - array['status','task_id','node_id','updated_at'] <> '{}'
    then raise exception 'タスク全体に上限以内の下調べを保存できない'; end if;
  perform public.fm_mcp_save_prep(token,task,null,'発表は図から始める','[]');
  perform public.fm_mcp_save_prep(token,task,action,'図の案','[]');
  perform public.fm_mcp_save_prep(token,task,action,'原図は資料の2ページ',links);
  result := public.fm_mcp_tasks(token,since);
  if jsonb_array_length(result) <> 1 or result#>'{0,origin}' is distinct from ref
    or result#>>'{0,goal}' is distinct from '発表で使える状態にする'
    or result#>'{0,next_action}' is distinct from jsonb_build_object('id',action,'title','図を描く')
    or jsonb_array_length(result#>'{0,preps}') <> 2 or result::text ~ 'memories|user_id|別の人の発表|図の案'
    or (result#>'{0,preps,0}') - 'updated_at' is distinct from '{"node_id":null,"summary":"発表は図から始める","links":[]}'::jsonb
    or (result#>'{0,preps,1}') - 'updated_at' is distinct from
      jsonb_build_object('node_id',action,'summary','原図は資料の2ページ','links',links)
    then raise exception '出どころ・ゴール・次の行動・最新1件の返却が違う'; end if;
  if public.fm_mcp_tasks(pg_temp.h('basic'),since) <> '[]' or public.fm_mcp_tasks(pg_temp.h('old'))::text ~ 'origin|preps'
    or public.fm_mcp_schedule(token)::text ~ '授業の案内|原図|preps|origin'
    or public.fm_mcp_schedule(token,7,since)->'deadlines' <> '[]'
    then raise exception '下調べが未許可の接続や作業予定に混ざった'; end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', md5('prep-other')::uuid::text, true);
  delete from public.fm_task_preps where task_id = task;
  if found or exists (select from public.fm_task_preps where task_id = task)
    then raise exception '他人の下調べを読めた、または消せた'; end if;
  perform set_config('request.jwt.claim.sub', u::text, true);
  if (select count(*) from public.fm_task_preps where task_id = task) <> 2 then raise exception '本人が読めない'; end if;
  begin
    update public.fm_task_preps set summary = '直接の操作' where task_id = task;
    raise exception '本人が直接上書きできた';
  exception when insufficient_privilege then null; end;
  since := (result#>>'{0,updated_at}')::timestamptz;
  delete from public.fm_task_preps where task_id = task and node_id is null;
  if jsonb_array_length(public.fm_mcp_tasks(token,since)#>'{0,preps}') is distinct from 1
    or (select updated_at from public.fm_tasks where id = task) is distinct from task_version
    then raise exception '削除の差分がない、または木の編集時刻が変わった'; end if;
  update public.fm_task_nodes set archived_at = clock_timestamp() where id = action;
  set constraints fm_require_remaining_action immediate;
  if exists (select from public.fm_task_preps where task_id = task)
    or public.fm_mcp_save_prep(token,task,action,'要点','[]') <> '{"status":"not_found"}'
    then raise exception '退避した行動に下調べが残った'; end if;

  reset role;
  if (select count(*) from fm_private.mcp_writes where user_id = u and mcp_writes.action = 'prep') <> 4
    then raise exception '失敗が枠を使った、または上書き・削除で枠が戻った'; end if;
  for i in 5..20 loop
    if public.fm_mcp_save_prep(token,task,null,'資料を確認する','[]')->>'status' is distinct from 'saved'
      then raise exception '上限前に止まった'; end if;
  end loop;
  if public.fm_mcp_save_prep(pg_temp.h('access-enabled'),second,null,'別の資料','[]') <> '{"status":"limit"}'
    or public.fm_mcp_add_task(token,'別枠の候補') is null then raise exception '下調べの上限が違う'; end if;
  update fm_private.mcp_writes set written_at = now() - interval '24 hours' where user_id = u and mcp_writes.action = 'prep';
  if public.fm_mcp_save_prep(token,second,null,'別の資料','[]')->>'status' is distinct from 'saved'
    then raise exception '24時間後も保存できない'; end if;
  delete from public.fm_tasks where id = second;
  if exists (select from public.fm_task_preps where task_id = second)
    or exists (select from fm_private.mcp_prep_changes where task_id = second)
    then raise exception 'タスクの削除後も下調べが残った'; end if;
  perform public.fm_oauth_revoke(token);
  begin
    perform public.fm_mcp_save_prep(token,task,null,'要点','[]');
    raise exception '取り消し後も保存できた';
  exception when invalid_authorization_specification then null; end;
end
$$;

rollback;
