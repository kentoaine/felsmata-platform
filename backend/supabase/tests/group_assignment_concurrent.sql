create extension if not exists dblink;
insert into auth.users select md5(actor)::uuid from unnest(array['assign-owner','assign-member']) actor;
insert into fm_group_groups(id, name) values (md5('assign-group')::uuid, '担当の同時追加');
insert into fm_group_memberships(group_id, user_id, role, status)
  select md5('assign-group')::uuid, md5('assign-' || actor)::uuid, actor, 'active'
  from unnest(array['owner','member']) actor;

do $$
declare
  grp uuid := md5('assign-group')::uuid;
  owner_id uuid := md5('assign-owner')::uuid;
  member_id uuid := md5('assign-member')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  first_pid int; second_pid int; task uuid; conditional boolean; deadline timestamptz;
begin
  perform dblink_connect('first', conn);
  perform dblink_connect('second', conn);
  first_pid := (select pid from dblink('first', 'select pg_backend_pid()') as s(pid int));
  second_pid := (select pid from dblink('second', 'select pg_backend_pid()') as s(pid int));
  perform dblink_exec('first', format('set role authenticated; set request.jwt.claim.sub = %L', owner_id));
  perform dblink_exec('second', format('set role authenticated; set statement_timeout = ''15s'';
    set request.jwt.claim.sub = %L', member_id));

  foreach conditional in array array[true, false] loop
    task := gen_random_uuid();
    perform dblink_exec('first', format('insert into fm_group_tasks (group_id, id, title, scope)
      values (%L, %L, ''準備'', ''team'')', grp, task));
    perform dblink_exec('first', 'begin');
    perform * from dblink('first', format('select fm_group_assign_task(%L,%L,%L,%L)', grp, task, owner_id, conditional)) as s(v text);
    perform dblink_send_query('second', format('select fm_group_assign_task(%L,%L,%L,true)', grp, task, member_id));
    deadline := clock_timestamp() + interval '10 seconds';
    while not (first_pid = any(pg_blocking_pids(second_pid))) loop
      if clock_timestamp() > deadline then raise exception '配分の確定が先の追加を待たなかった'; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('first', 'commit');
    begin
      perform * from dblink_get_result('second') as s(v text);
      raise exception '別の担当が付いたタスクに配分を追加した';
    exception when sqlstate 'PT409' then null;
    end;
    perform * from dblink_get_result('second') as s(v text);
    if (select array_agg(user_id) from fm_group_task_assignments where task_id = task)
        is distinct from array[owner_id] then raise exception '先の担当が残らなかった'; end if;
  end loop;
  perform dblink_disconnect('first');
  perform dblink_disconnect('second');
end $$;
