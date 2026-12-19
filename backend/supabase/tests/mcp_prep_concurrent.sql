\set ON_ERROR_STOP on
create extension if not exists dblink;
insert into auth.users values (md5('prep-race-owner')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope, prep_enabled, last_used_at)
  select md5('prep-race-grant-' || i)::uuid, md5('prep-race-owner')::uuid,
    'prep-race-' || i, '下調べの確認', 'agent.example.invalid', 'schedule', true, now() from generate_series(1,2) i;
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
  select md5('prep-race-' || i), md5('prep-race-grant-' || i)::uuid, 'access', now() + interval '1 hour'
    from generate_series(1,2) i;
insert into public.fm_tasks(id, user_id, title)
  select md5('prep-race-task-' || i)::uuid, md5('prep-race-owner')::uuid, '資料 ' || i from generate_series(1,2) i;
insert into fm_private.mcp_writes(user_id, action)
  select md5('prep-race-owner')::uuid, 'prep' from generate_series(1,19);

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  first_pid int;
  second_pid int;
  query text := 'select fm_mcp_save_prep(%L,%L,null,''発表の要点'',''[]'')';
  first_result jsonb;
  second_result jsonb;
  deadline timestamptz;
begin
  perform dblink_connect('first', conn);
  perform dblink_connect('second', conn);
  first_pid := (select pid from dblink('first','select pg_backend_pid()') as s(pid int));
  second_pid := (select pid from dblink('second','select pg_backend_pid()') as s(pid int));
  perform dblink_exec('first', 'set role anon; begin');
  perform dblink_exec('second', 'set role anon; set statement_timeout = ''15s''');
  first_result := (select r from dblink('first', format(query, md5('prep-race-1'), md5('prep-race-task-1'))) as s(r jsonb));
  perform dblink_send_query('second', format(query, md5('prep-race-2'), md5('prep-race-task-2')));
  deadline := clock_timestamp() + interval '10 seconds';
  while not first_pid = any(pg_blocking_pids(second_pid)) loop
    if clock_timestamp() > deadline then raise exception '別接続の保存を待たなかった'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('first', 'commit');
  second_result := (select r from dblink_get_result('second') as s(r jsonb));
  perform dblink_disconnect('first');
  perform dblink_disconnect('second');
  if first_result->>'status' is distinct from 'saved' or second_result is distinct from '{"status":"limit"}'::jsonb
    or exists (select from public.fm_task_preps where task_id = md5('prep-race-task-2')::uuid)
    then raise exception '別の接続と別のタスクへの同時の書き込みで上限を超えた'; end if;
end
$$;
delete from auth.users where id = md5('prep-race-owner')::uuid;
