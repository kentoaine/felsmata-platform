\set ON_ERROR_STOP on
create extension if not exists dblink;
insert into auth.users values (md5('proposal-race-owner')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope, last_used_at)
  values (md5('proposal-race-grant')::uuid, md5('proposal-race-owner')::uuid,
          'race', 'テスト', 'agent.example.invalid', 'schedule', now());
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
  values (md5('proposal-race'), md5('proposal-race-grant')::uuid, 'access', now() + interval '1 hour');

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  first_pid int; second_pid int;
  token text := md5('proposal-race');
  propose text := format('select fm_mcp_propose_tasks(%L,%L)', token, '[{"title":"英語のスライド","origin":{"kind":"chat","label":"連絡"}}]');
  similar_query text := format('select fm_mcp_propose_tasks(%L,%L)', token, '[{"title":"英語プレゼンの資料","origin":{"kind":"mail","label":"連絡"}}]');
  final_query text := format('select fm_mcp_propose_tasks(%L,%L)', token, '[{"title":"会場の手配","origin":{"kind":"other","label":"会合"}}]');
  deadline timestamptz;
  created jsonb; second_result jsonb;
begin
  perform dblink_connect('first', conn);
  perform dblink_connect('second', conn);
  first_pid := (select pid from dblink('first', 'select pg_backend_pid()') as s(pid int));
  second_pid := (select pid from dblink('second', 'select pg_backend_pid()') as s(pid int));
  perform dblink_exec('first', 'set role anon');
  perform dblink_exec('second', 'set role anon; set statement_timeout = ''15s''');
  for race in 1..2 loop
    perform dblink_exec('first', 'begin');
    if race = 1 then
      created := (select result from dblink('first', propose) as s(result jsonb));
      perform dblink_send_query('second', similar_query);
    else
      perform from dblink('first', format('select fm_mcp_add_task(%L, ''本人からの依頼'') from generate_series(1,19)', token)) as s(id uuid);
      perform dblink_send_query('second', final_query);
    end if;
    deadline := clock_timestamp() + interval '10 seconds';
    while not first_pid = any(pg_blocking_pids(second_pid)) loop
      if clock_timestamp() > deadline then raise exception '他方の提案・追加を待たなかった'; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('first', 'commit');
    second_result := (select result from dblink_get_result('second') as s(result jsonb));
    perform from dblink_get_result('second') as s(result jsonb);
    if race = 1 and (created#>>'{0,status}' is distinct from 'created'
      or second_result#>>'{0,status}' is distinct from 'duplicate' or second_result#>>'{0,id}' is distinct from created#>>'{0,id}')
      then raise exception '同時に届いた言い換えが二重登録された'; end if;
    if race = 2 and second_result is distinct from '[{"status":"limit"}]'::jsonb
      then raise exception '同時の add_task と propose_tasks で上限を超えた'; end if;
  end loop;
  perform dblink_disconnect('first');
  perform dblink_disconnect('second');
end
$$;
delete from auth.users where id = md5('proposal-race-owner')::uuid;
