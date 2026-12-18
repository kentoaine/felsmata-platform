create extension if not exists dblink;
insert into auth.users values (md5('notice-race')::uuid);
insert into fm_private.share_policy_versions (version,approved_at) values ('notice-race', now());
do $$
declare
  g uuid := md5('notice-race-group')::uuid;
  u uuid := md5('notice-race')::uuid;
begin
  perform set_config('request.jwt.claim.sub',u::text,true);
  perform public.fm_group_create(g,'並行実行');
  perform public.fm_group_set_share(g,'overall','notice-race');
  perform public.fm_group_connector_begin(g,'discord',repeat('a',64));
  perform public.fm_group_connector_complete('discord',u,repeat('a',64),'123','サンプル',null,null,null);
  perform public.fm_group_connector_set_channel('discord',u,g,1,'456','連絡');
  perform public.fm_group_set_notice(g,'{"discord":2}',(select preview_id from public.fm_group_notice(g)),
    'notice-v1','notice-jev-v1');
  insert into public.fm_condition_daily(user_id,day,score,level)
    select u,current_date-i,50,case when i = 0 then 'low' else 'steady' end from generate_series(0,3) i;
end $$;

do $$
declare
  g uuid := md5('notice-race-group')::uuid;
  u uuid := md5('notice-race')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L',current_setting('unix_socket_directories'),
    current_setting('port'),current_database(),session_user);
  first_pid int;
  second_pid int;
  claim text := format('select facts_revision from fm_group_notice_begin(%L,%L,current_date)',g,u);
  post text;
  rev text;
  deadline timestamptz;
begin
  perform dblink_connect('first_job',conn);
  perform dblink_connect('second_job',conn);
  select pid into first_pid from dblink('first_job','select pg_backend_pid()') as t(pid int);
  select pid into second_pid from dblink('second_job','select pg_backend_pid()') as t(pid int);
  perform dblink_exec('first_job','set role service_role; begin');
  perform dblink_exec('second_job','set role service_role');
  select r into strict rev from dblink('first_job',claim) as t(r text);
  post := format('select channel_id from fm_group_notice_send_begin(%L,%L,current_date,''discord'',2,%L)',g,u,rev);
  for i in 1..2 loop
    if i = 2 then
      perform dblink_exec('first_job',format('reset role; begin; set local role authenticated;
        set local request.jwt.claim.sub = %L',u));
      perform * from dblink('first_job',format('select fm_group_set_share(%L,''hidden'',null)',g)) as t(r text);
    end if;
    perform dblink_send_query('second_job', case when i = 1 then claim else post end);
    deadline := clock_timestamp() + interval '10 seconds';
    while not (first_pid = any(pg_blocking_pids(second_pid))) loop
      if clock_timestamp() > deadline then raise exception 'notice did not wait for transaction %',i; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('first_job','commit');
    if exists (select from dblink_get_result('second_job') as t(r text))
      then raise exception 'duplicate decision or post after hide'; end if;
    perform * from dblink_get_result('second_job') as t(r text);
  end loop;
  perform dblink_disconnect('first_job');
  perform dblink_disconnect('second_job');
end $$;
delete from public.fm_group_groups where id = md5('notice-race-group')::uuid;
delete from auth.users where id = md5('notice-race')::uuid;
delete from fm_private.share_policy_versions where version = 'notice-race';
