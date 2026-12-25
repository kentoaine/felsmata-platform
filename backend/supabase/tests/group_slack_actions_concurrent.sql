insert into auth.users select md5('response-race-' || actor)::uuid from unnest(array['owner','peer']) actor;
insert into fm_group_groups(id,name) values (md5('response-race')::uuid,'同時の回答');
insert into fm_group_memberships(group_id,user_id,role,status)
  select md5('response-race')::uuid, md5('response-race-' || actor)::uuid,
    case when actor = 'owner' then 'owner' else 'member' end, 'active'
  from unnest(array['owner','peer']) actor;
insert into fm_group_connector_connections (group_id,provider,workspace_id,workspace_name,bot_user_id,channel_id,channel_name,revision)
  values (md5('response-race')::uuid,'slack','TREPLY','work','UBOT','CREPLY','sample',1);

do $$
declare
  grp uuid := md5('response-race')::uuid;
  sender uuid := md5('response-race-owner')::uuid;
  peer uuid := md5('response-race-peer')::uuid;
  sid uuid := gen_random_uuid();
  meeting uuid;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform fm_group_connector_slack_link(grp);
  perform set_config('request.jwt.claim.sub',sender::text,true);
  select id into strict meeting from fm_group_save_meeting(grp,null,
    jsonb_build_object('title','同時の回答','start_at',now(),'end_at',now()+interval '1 hour'),array[sender,peer]);
  perform from fm_group_connector_send_begin(grp,'slack',sid,1,meeting,'decline');
  perform fm_group_connector_send_finish('slack',sid,'unknown');
end $$;

create function pg_temp.race_replies(first_query text, second_query text, web_session text default null)
returns text[] language plpgsql as $$
declare first_pid int; second_pid int; deadline timestamptz; first_result text; second_result text;
begin
  first_pid := (select pid from dblink('first', 'select pg_backend_pid()') as s(pid int));
  second_pid := (select pid from dblink('second', 'select pg_backend_pid()') as s(pid int));
  perform dblink_exec('first','begin');
  perform dblink_exec('second','begin');
  if web_session is not null then
    perform dblink_exec(web_session,format('set local role authenticated; set local request.jwt.claim.sub = %L',
      md5('response-race-peer')::uuid));
  end if;
  select v into strict first_result from dblink('first',first_query) as s(v text);
  perform dblink_send_query('second',second_query);
  deadline := clock_timestamp() + interval '10 seconds';
  while not (first_pid = any(pg_blocking_pids(second_pid))) loop
    if clock_timestamp() > deadline then raise exception '後からの操作が先の操作を待たなかった'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('first','commit');
  select v into strict second_result from dblink_get_result('second') as s(v text);
  perform * from dblink_get_result('second') as s(v text);
  perform dblink_exec('second','commit');
  return array[first_result,second_result];
end $$;

do $$
declare
  grp uuid := md5('response-race')::uuid;
  peer uuid := md5('response-race-peer')::uuid;
  sender uuid := md5('response-race-owner')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  ref uuid; meeting uuid; digest text; session_name text;
  web text; slack text; expected text; replies text[];
begin
  foreach session_name in array array['first','second'] loop
    perform dblink_connect(session_name,conn);
    perform dblink_exec(session_name,'set statement_timeout = ''15s''; set role service_role');
  end loop;

  select code_hash into strict digest from fm_private.group_slack_members where group_id = grp;
  replies := pg_temp.race_replies(
    format('select fm_group_connector_slack_accept(''TREPLY'',''UONE'',%L)',digest),
    format('select fm_group_connector_slack_accept(''TREPLY'',''UTWO'',%L)',digest));
  if replies is distinct from array['linked','invalid'] or not exists (
    select from fm_private.group_slack_members where group_id = grp and slack_user_id = 'UONE' and user_id = peer and code_hash is null
  ) then raise exception '同じコードが二重に使われたか、先の連携が失われた'; end if;

  select action_id,meeting_id into strict ref,meeting from fm_muripo_sends where meeting_group_id = grp;
  web := format('update fm_group_meeting_participants set attendance = ''attending''
    where meeting_id = %L and user_id = %L returning attendance',meeting,peer);
  foreach session_name in array array['first','second'] loop
    slack := format('select fm_group_connector_slack_action(''TREPLY'',''CREPLY'',''UONE'',''meeting_alternative'',%L,%L)->>''status''',
      ref,clock_timestamp() + interval '1 second');
    if session_name = 'first' then
      replies := pg_temp.race_replies(web,slack,session_name);
      expected := 'async';
    else
      replies := pg_temp.race_replies(slack,web,session_name);
      expected := 'attending';
    end if;
    if replies[1] is distinct from (case when session_name = 'first' then 'attending' else 'async' end)
      or replies[2] is distinct from expected
      or (select v from dblink('first',slack) as s(v text)) is distinct from 'unavailable'
      or (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = peer) is distinct from expected
      or (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = sender) is distinct from 'declined'
      then raise exception 'Web が % のとき、同時の回答か同じ操作の再送で出欠が変わった',session_name; end if;
  end loop;

  perform pg_temp.race_replies('select fm_group_connector_slack_uninstall(''TREPLY'',''EvRace'',''[]'')',
    format('select fm_group_connector_slack_uninstall(''TREPLY'',''EvRace'',%L)',
      jsonb_build_array(jsonb_build_object('group_id',grp,'revision',1))));
  if not exists (select from fm_group_connector_connections where group_id = grp and disabled_at is null)
    or (select count(*) from fm_private.group_slack_events where event_id = 'EvRace') <> 1
    then raise exception '同時に届いた同じイベントを二重に処理した'; end if;
  perform dblink_disconnect('first');
  perform dblink_disconnect('second');
end $$;
