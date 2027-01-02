begin;
insert into auth.users values (md5('links-a')::uuid), (md5('links-b')::uuid);
insert into public.fm_tasks (user_id, id, title)
  select md5(case when i = 9 then 'links-b' else 'links-a' end)::uuid, md5('link-' || i)::uuid, '同じ題名'
  from generate_series(1,9) i;
insert into public.fm_task_nodes (id, user_id, task_id, title, is_action, after_ids)
  select md5('action-' || i)::uuid, md5('links-a')::uuid, md5('link-5')::uuid, '工程' || i, true,
    case when i = 2 then array[md5('action-1')::uuid] else '{}'::uuid[] end from generate_series(1,2) i;

create function pg_temp.link(i int, a int, b int, kind text, evidence jsonb default '{"source":"owner"}',
  src uuid default null, dst uuid default null, version timestamptz default null)
returns text language sql as $$
  select public.fm_add_task_link(md5('op-' || i)::uuid, md5('link-' || a)::uuid, src,
    coalesce(version, (select updated_at from public.fm_tasks where id = md5('link-' || a)::uuid)),
    md5('link-' || b)::uuid, dst, (select updated_at from public.fm_tasks where id = md5('link-' || b)::uuid),
    kind, 0, evidence)
$$;

do $$ begin
  if has_column_privilege('anon','public.fm_task_links','id','select')
    or has_table_privilege('authenticated','public.fm_task_links','insert,update,delete')
    or has_column_privilege('authenticated','public.fm_task_links','evidence','select')
    or exists (select from pg_proc where proname in ('fm_add_task_link','fm_remove_task_link')
      and has_function_privilege('anon',oid,'execute')) then raise exception 'unexpected link privileges'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', md5('links-a')::uuid::text, true);
do $$
declare
  claim jsonb := '{"occurrence":"1","outcomeId":"report","acceptance":"sent"}';
  proof jsonb := jsonb_build_object('source','owner','from',claim,'to',claim);
  first_step uuid := md5('action-1')::uuid;
  last_step uuid := md5('action-2')::uuid;
begin
  assert pg_temp.link(1,1,1,'before') = 'invalid_link';
  assert pg_temp.link(1,1,9,'requires') = 'endpoint_not_found';
  assert pg_temp.link(1,1,2,'part',src => first_step) = 'endpoint_not_found';
  assert pg_temp.link(1,1,2,'part',version => '2000-01-01') = 'task_changed';
  assert pg_temp.link(1,1,2,'same','{"source":"owner","title":"同じ題名"}') = 'invalid_link';
  assert pg_temp.link(1,1,2,'same',proof || '{"source":"model"}') = 'invalid_link';
  assert pg_temp.link(1,1,2,'same',proof #- '{to,acceptance}') = 'invalid_link';
  assert pg_temp.link(1,1,2,'same','{"source":"suggestion"}') = 'candidate';
  assert pg_temp.link(2,1,2,'same',jsonb_set(proof,'{to,recipient}','"x"')) = 'candidate';
  assert pg_temp.link(3,7,8,'same',jsonb_set(proof,'{to,occurrence}','"2"')) = 'rejected';
  assert not exists (select id from public.fm_task_links);
  assert public.fm_remove_task_link(md5('op-2')::uuid);
  assert pg_temp.link(4,1,2,'requires') = 'confirmed';
  assert pg_temp.link(4,1,2,'requires') = 'confirmed';
  assert pg_temp.link(4,2,1,'requires') = 'link_conflict';
  assert pg_temp.link(5,2,3,'part') = 'confirmed';
  assert pg_temp.link(6,3,1,'before') = 'link_cycle';
  assert pg_temp.link(6,1,3,'same',proof) = 'link_cycle';
  assert pg_temp.link(6,3,4,'same',proof) = 'confirmed';
  assert pg_temp.link(7,4,1,'before') = 'link_cycle';
  assert pg_temp.link(7,4,2,'same',proof) = 'link_cycle';
  assert public.fm_remove_task_link(md5('op-6')::uuid);
  assert pg_temp.link(6,3,4,'same',proof) = 'expired';
  assert pg_temp.link(7,4,1,'before') = 'confirmed';
  assert pg_temp.link(8,5,6,'requires',src => last_step) = 'confirmed';
  assert pg_temp.link(9,6,5,'before',dst => first_step) = 'link_cycle';
  assert pg_temp.link(9,6,5,'before') = 'link_cycle';
  assert pg_temp.link(9,6,5,'requires') = 'confirmed';
  assert pg_temp.link(10,7,8,'same',proof) = 'candidate';
  assert pg_temp.link(11,3,6,'same',proof) = 'confirmed';
  assert pg_temp.link(12,6,7,'same',replace(proof::text,'report','other')::jsonb) = 'candidate';
  assert pg_temp.link(11,3,6,'same',proof) = 'candidate';
  assert (select count(id) from public.fm_task_links) = 5;
  update public.fm_task_steps set title = '旧版の編集' where id = first_step;
  assert not exists (select id from public.fm_task_links where from_task = md5('link-5')::uuid
    or to_task = md5('link-5')::uuid);
  delete from public.fm_tasks where id = md5('link-2')::uuid;
  assert (select count(id) from public.fm_task_links) = 1;
  assert not exists (select from public.fm_tasks where status = 'done');
end $$;
select set_config('request.jwt.claim.sub', md5('links-b')::uuid::text, true);
do $$ begin
  assert not exists (select id from public.fm_task_links);
  assert not public.fm_remove_task_link(md5('op-7')::uuid);
end $$;
rollback;

-- 二つの接続から互いに逆向きの辺を同時に確定しようとしても片方だけが残る。
create extension if not exists dblink;
insert into auth.users values (md5('links-race')::uuid);
insert into public.fm_tasks (user_id, id, title)
  select md5('links-race')::uuid, md5('links-race-' || i)::uuid, '競合' from generate_series(1,2) i;
do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  queries text[];
  pids int[];
  deadline timestamptz;
  result text;
begin
  for i in 1..2 loop
    perform dblink_connect('links' || i, conn);
    pids[i] := (select pid from dblink('links' || i, 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec('links' || i, format('set role authenticated; set statement_timeout = ''10s'';
      set request.jwt.claim.sub = %L', md5('links-race')::uuid));
    queries[i] := format('select public.fm_add_task_link(gen_random_uuid(),a.id,null,a.updated_at,
      b.id,null,b.updated_at,''before'',0,''{"source":"owner"}'')
      from public.fm_tasks a, public.fm_tasks b where a.id=%L and b.id=%L',
      md5('links-race-' || i)::uuid, md5('links-race-' || (3-i))::uuid);
  end loop;
  perform dblink_exec('links1','begin');
  select v into result from dblink('links1',queries[1]) as s(v text);
  assert result = 'confirmed';
  perform dblink_send_query('links2',queries[2]);
  deadline := clock_timestamp() + interval '8 seconds';
  while not (pids[1] = any(pg_blocking_pids(pids[2]))) loop
    if clock_timestamp() > deadline then raise exception 'リンクの確定が直列化されなかった'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('links1','commit');
  select v into result from dblink_get_result('links2') as s(v text);
  assert result = 'link_cycle';
  perform dblink_disconnect('links1');
  perform dblink_disconnect('links2');
end $$;
delete from auth.users where id = md5('links-race')::uuid;
