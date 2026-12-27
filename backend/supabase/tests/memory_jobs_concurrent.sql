insert into auth.users values (md5('memory-race-a')::uuid),(md5('memory-race-b')::uuid);
insert into fm_profiles(user_id,ai_consent_version,ai_consent_at)
  select md5(label)::uuid,'ai-v2',now() from unnest(array['memory-race-a','memory-race-b']) label;
insert into fm_tasks(user_id,title,status) values (md5('memory-race-a')::uuid,'架空の承認済みタスク','open');
insert into fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope)
  values (md5('race-grant')::uuid,md5('memory-race-b')::uuid,'race','提案テスト','agent.example.invalid','schedule');
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  values (md5('race-query'),md5('race-grant')::uuid,'access',now()+interval '1 hour');
do $$
declare
  a uuid := md5('memory-race-a')::uuid; b uuid := md5('memory-race-b')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L',current_setting('unix_socket_directories'),
    current_setting('port'),current_database(),session_user);
  claim text := format('select fm_claim_embedding(%L,null)',a);
  pid_a int; pid_b int; amount int; deadline timestamptz; ticket uuid;
begin
  perform dblink_connect('save',conn);
  perform dblink_connect('cron',conn);
  select pid into pid_a from dblink('save','select pg_backend_pid()') as t(pid int);
  select pid into pid_b from dblink('cron','select pg_backend_pid()') as t(pid int);
  perform dblink_exec('save','set role service_role; begin');
  perform dblink_exec('cron','set role service_role; set statement_timeout = ''12s''');
  select (row->>'ticket')::uuid into ticket from dblink('save',claim) as t(row jsonb);
  if ticket is null or exists (select from dblink('cron',claim) as t(job jsonb) where job is not null)
    then raise exception '同時に同じ対象を取得した'; end if;
  for i in 1..7 loop
    select n into amount from dblink('save',format('select fm_reserve_query_embeddings(%L,8)',a)) as t(n int);
    if amount <> 8 then raise exception '先行予約の件数が違う'; end if;
  end loop;
  perform dblink_send_query('cron',format('select fm_reserve_query_embeddings(null,8,%L)',md5('race-query')));
  deadline := clock_timestamp()+interval '10 seconds';
  while not (pid_a = any(pg_blocking_pids(pid_b))) loop
    if clock_timestamp() > deadline then raise exception '別利用者の処理と送信枠を共有していない'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('save','commit');
  select n into strict amount from dblink_get_result('cron') as t(n int);
  if amount <> 3 or (select sum(slots) from fm_private.embedding_requests) <> 60
    or fm_reserve_query_embeddings(b,1) <> 0 or fm_reserve_query_embeddings(null,1,md5('race-query')) <> 0
    then raise exception 'タスク・予定・別利用者のMCP提案の競合時に60件を超えた'; end if;
  perform * from dblink_get_result('cron') as t(n int);
  perform dblink_disconnect('save');
  perform dblink_disconnect('cron');
end $$;
delete from auth.users where id in (md5('memory-race-a')::uuid, md5('memory-race-b')::uuid);
delete from fm_private.embedding_requests;
select 'memory jobs concurrent ok' as result;
