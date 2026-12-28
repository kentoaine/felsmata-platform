\set ON_ERROR_STOP on
create extension if not exists dblink;
insert into auth.users values (md5('dialogue-race')::uuid);
insert into public.fm_profiles(user_id,ai_consent_version,ai_consent_at) values (md5('dialogue-race')::uuid,'ai-v2',now());
insert into public.fm_mcp_grants(id,user_id,client_id,client_name,redirect_host,scope,last_used_at)
  select md5(k)::uuid,md5('dialogue-race')::uuid,k,'作業用AI','example.invalid','schedule context',now()
  from unnest(array['dialogue-race','dialogue-second']) k;
insert into fm_private.mcp_tokens(token_hash,grant_id,kind,expires_at)
  select md5(k),md5(k)::uuid,'access',now()+interval '1 hour'
  from unnest(array['dialogue-race','dialogue-second']) k;

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  user_id uuid := md5('dialogue-race')::uuid;
  token text := md5('dialogue-race');
  session_id uuid;
  item_id uuid;
  pid_a int;
  pid_b int;
  deadline timestamptz;
  query text;
  other_query text;
  other_session uuid;
  first_result jsonb;
  second_result jsonb;
begin
  perform dblink_connect('a',conn);
  perform dblink_connect('b',conn);
  pid_a := (select pid from dblink('a','select pg_backend_pid()') as r(pid int));
  pid_b := (select pid from dblink('b','select pg_backend_pid()') as r(pid int));
  for i in 1..4 loop
    if i = 1 then
      query := format('select public.fm_begin_introduction(%L,array[''tasks''],false)',user_id);
    elsif i = 2 then
      perform from dblink('a',format('select public.fm_mcp_get_introduction(%L)',token)) as r(data jsonb);
      query := format('select public.fm_mcp_answer_introduction(%L,%L,''tasks'',%L,%L)',token,session_id,
        '[{"text":"字幕を確認する","basis":"user_said","masked":false}]','{"invalid":0,"duplicate":0}');
    elsif i = 3 then
      select id into strict item_id from fm_private.dialogue_items where dialogue_id = session_id;
      query := format('select public.fm_decide_introduction(%L::uuid,%L::uuid,true,null::text,null::jsonb)',session_id,item_id);
    else
      if first_result->>'phase' is distinct from 'done' or first_result#>>'{turns,0,items,0,answer}' is distinct from 'accepted'
        or (select count(*) from public.fm_tasks t where t.user_id = md5('dialogue-race')::uuid and status = 'inbox') <> 1
        then raise exception '反映を二度行ったか候補が残っていない'; end if;
      select (data->>'id')::uuid into session_id from dblink('a',
        format('select public.fm_begin_introduction(%L,array[''tasks''],false)',user_id)) as r(data jsonb);
      select (data->>'id')::uuid into other_session from dblink('b',
        format('select public.fm_begin_introduction(%L,array[''tasks''],false)',md5('dialogue-second'))) as r(data jsonb);
      perform from dblink('a',format('select public.fm_mcp_get_introduction(%L)',token)) as r(data jsonb);
      perform from dblink('b',format('select public.fm_mcp_get_introduction(%L)',md5('dialogue-second'))) as r(data jsonb);
      query := format('select public.fm_mcp_answer_introduction(%L,%L,''tasks'',%L,%L)',token,session_id,
        '[{"text":"図表の下書き","basis":"user_said","masked":false,"due_on":"2028-04-01"}]','{"invalid":0,"duplicate":0}');
      other_query := format('select public.fm_mcp_answer_introduction(%L,%L,''tasks'',%L,%L)',md5('dialogue-second'),other_session,
        '[{"text":"図表の下書き","basis":"user_said","masked":false,"project":"図録","due_on":"2028-04-02"}]','{"invalid":0,"duplicate":0}');
    end if;
    perform dblink_exec(name,format('set statement_timeout = ''15s''; set role %I; set request.method = ''POST''; set request.jwt.claim.sub = %L',
      case when i in (2,4) then 'service_role' else 'authenticated' end,user_id)) from unnest(array['a','b']) name;
    perform dblink_exec('a','begin');
    first_result := (select data from dblink('a',query) as r(data jsonb));
    perform dblink_send_query('b',coalesce(other_query,query));
    deadline := clock_timestamp() + interval '10 seconds';
    while not pid_a = any(pg_blocking_pids(pid_b)) loop
      if clock_timestamp() > deadline then raise exception '同時の操作が先の処理を待たない'; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('a','commit');
    second_result := (select data from dblink_get_result('b') as r(data jsonb));
    perform from dblink_get_result('b') as r(data jsonb);
    if first_result is null or first_result ? 'error' or first_result is distinct from second_result
      then raise exception '同時に届いた同じ要求の結果が一致しない %',i; end if;
    if i = 1 then session_id := (first_result->>'id')::uuid; end if;
  end loop;
  if (select count(*) from public.fm_tasks t where t.user_id = md5('dialogue-race')::uuid) <> 2
    or not exists (select from public.fm_tasks t where t.user_id = md5('dialogue-race')::uuid and status = 'inbox'
      and title = '図表の下書き' and project = '図録' and due_at is null)
    then raise exception '2接続の同時回答を同じ候補に統合できない'; end if;
  perform dblink_disconnect('a');
  perform dblink_disconnect('b');
end $$;

delete from auth.users where id = md5('dialogue-race')::uuid;
