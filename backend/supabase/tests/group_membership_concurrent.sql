-- AC-1-19: 使い捨て DB の二接続で、招待の受け入れと取り外しのロック待ちを両順序で確認する。
create extension dblink;
insert into auth.users select md5(actor)::uuid from unnest(array['race-owner','race-member']) actor;
insert into fm_profiles (user_id, onboarded_at) values (md5('race-member')::uuid, now());
set role authenticated;
select set_config('request.jwt.claim.sub', md5('race-owner')::uuid::text, false);
select fm_group_create(md5('race-group')::uuid, '同時参加の検査');
do $$ begin
  set local role postgres;
  perform set_config('test.race_invite',fm_group_issue_invite(md5('race-group')::uuid),false);
  set local role authenticated;
end $$;
select set_config('request.jwt.claim.sub', md5('race-member')::uuid::text, false);
select fm_group_accept_invite(p_token => current_setting('test.race_invite'));
reset role;

do $$
declare
  grp uuid := md5('race-group')::uuid;
  member_id uuid := md5('race-member')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  actors text[] := array['race-owner','race-member'];
  actions text[] := array[format('select fm_group_set_membership(%L,%L,''removed'')',grp,member_id),
                          format('select fm_group_accept_invite(p_token => %L)',current_setting('test.race_invite'))];
  pids int[]; first_actor int; second_actor int; deadline timestamptz;
  expected text[] := array['pending','removed'];
begin
  for i in 1..2 loop
    perform dblink_connect(actors[i], conn);
    pids[i] := (select pid from dblink(actors[i], 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec(actors[i], format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', md5(actors[i])::uuid));
  end loop;
  for first_actor in 1..2 loop
    second_actor := 3 - first_actor;
    perform * from dblink(actors[1], format('select fm_group_approve_membership(%L,%L)',grp,member_id)) as s(v text);
    perform dblink_exec(actors[first_actor], 'begin');
    perform * from dblink(actors[first_actor], actions[first_actor]) as s(v text);
    perform dblink_send_query(actors[second_actor], actions[second_actor]);
    deadline := clock_timestamp() + interval '10 seconds';
    while not (pids[first_actor] = any(pg_blocking_pids(pids[second_actor]))) loop
      if clock_timestamp() > deadline then raise exception '所属の更新がロックを待たなかった'; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec(actors[first_actor], 'commit');
    perform * from dblink_get_result(actors[second_actor]) as s(v text);
    perform * from dblink_get_result(actors[second_actor]) as s(v text);
    if (select status from fm_group_memberships where group_id=grp and user_id=member_id)
        is distinct from expected[first_actor] then raise exception '並行更新後の所属が不正'; end if;
  end loop;
  perform dblink_disconnect(actors[1]);
  perform dblink_disconnect(actors[2]);
end $$;
