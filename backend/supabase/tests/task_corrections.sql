begin;
insert into auth.users values (md5('correction-owner')::uuid), (md5('correction-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('correction-owner')::uuid::text, true);

do $$
declare
  a uuid;
  b uuid;
  n uuid;
  m uuid;
  av timestamptz;
  bv timestamptz;
  op uuid := gen_random_uuid();
  pair uuid;
  node_pair uuid;
  rev uuid;
  rev_op uuid := gen_random_uuid();
  first_id uuid;
  latest uuid;
  at_time timestamptz := '2026-12-10 10:00+09';
  day date := '2026-12-15';
  call uuid;
  item uuid;
begin
  if has_table_privilege('anon','public.fm_task_corrections','select,insert,update,delete')
    or has_table_privilege('anon','public.fm_active_task_corrections','select')
    or has_table_privilege('authenticated','public.fm_task_corrections','insert,update,delete,truncate')
    or exists (select from pg_proc where proname in ('fm_record_task_correction','record_task_correction')
      and has_function_privilege('anon', oid,'execute')) then raise exception 'unsafe grants'; end if;

  insert into public.fm_tasks(title) values ('原稿') returning id into a;
  insert into public.fm_tasks(title) values ('原稿') returning id into b;
  insert into public.fm_task_steps(task_id, title) values (a, '準備') returning id into n;
  insert into public.fm_task_steps(task_id, title) values (b, '準備') returning id into m;
  select updated_at into av from public.fm_tasks where id = a;
  select updated_at into bv from public.fm_tasks where id = b;

  pair := public.fm_record_task_correction(op, 'separate_pair', at_time, a, av, null, b, bv);
  if pair is distinct from public.fm_record_task_correction(op, 'separate_pair', at_time, b, bv, null, a, av)
    or (select count(*) from public.fm_active_task_corrections where prevent_merge and priority = 'owner'
      and task_id = least(a,b) and other_task_id = greatest(a,b) and occurrence is null) <> 1
    then raise exception 'pair replay failed'; end if;
  begin
    perform public.fm_record_task_correction(op, 'separate_pair', at_time, a, av, null, b, bv, null, day);
    raise exception 'changed payload accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'separate_pair',at_time,a,av,null,a,av);
    raise exception 'self pair accepted';
  exception when check_violation then null; end;
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'separate_pair',at_time,a,av,m,b,bv,n);
    raise exception 'wrong node accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'separate_pair',at_time,a,av,n,b,bv + interval '1 second',m);
    raise exception 'wrong second version accepted';
  exception when sqlstate 'PT409' then null; end;
  node_pair := public.fm_record_task_correction(gen_random_uuid(),'separate_pair',at_time,a,av,n,b,bv,m,day);

  latest := public.fm_record_task_correction(gen_random_uuid(),'set_start',at_time,a,av,
    p_occurrence => day, p_value_at => '2026-12-15 14:00+09');
  first_id := public.fm_record_task_correction(gen_random_uuid(),'set_start',at_time - interval '1 hour',a,av,
    p_occurrence => day, p_value_at => '2026-12-15 10:00+09');
  perform public.fm_record_task_correction(gen_random_uuid(),'set_deadline',at_time,a,av,
    p_occurrence => day, p_value_at => '2026-12-16 10:00+09');
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'set_start',at_time,a,av,p_value_at => now());
    raise exception 'series-wide correction accepted';
  exception when check_violation then null; end;

  insert into public.fm_calls(kind) values ('manual') returning id into call;
  insert into public.fm_call_items(call_id,item_group,title) values (call,'plan','原稿') returning id into item;
  if public.fm_apply_call_review(call, array[item], '[]', '[]',
     jsonb_build_array(jsonb_build_object('item_id',item,'task_id',a,'planned_at','2026-12-15 12:00+09')),
     '[]','[]','{}',true) is distinct from 1 then raise exception 'legacy call failed'; end if;
  if not exists (select from public.fm_tasks where id = a and planned_at = '2026-12-15 12:00+09')
    or not exists (select from public.fm_active_task_corrections where id = latest and value_at = '2026-12-15 14:00+09')
    or exists (select from public.fm_active_task_corrections where id = first_id)
    or (select count(*) from public.fm_active_task_corrections where occurrence = day) <> 3
    or exists (select from public.fm_active_task_corrections where kind = 'set_start' and occurrence is distinct from day)
    then raise exception 'delayed data replaced or expanded correction'; end if;
  if (public.fm_task_correction_state(a, day)->>'startAt')::timestamptz is distinct from '2026-12-15 14:00+09'::timestamptz
    or (public.fm_task_correction_state(a, day+1)->>'startAt')::timestamptz is distinct from '2026-12-15 12:00+09'::timestamptz
    or jsonb_array_length(public.fm_task_correction_state(b, day)->'corrections') <> 2
    or jsonb_array_length(public.fm_task_correction_state(b, day+1)->'corrections') <> 1
    then raise exception 'wrong scope or priority'; end if;
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'separate_pair',at_time,a,av,null,b,bv);
    raise exception 'stale target accepted';
  exception when sqlstate 'PT409' then null; end;
  perform public.fm_set_step_done(n, now(), current_date);
  perform public.fm_complete_task(a, '{}');
  if not exists (select from public.fm_tasks where id = a and completed_at is not null)
    or exists (select from public.fm_task_steps where id = m and done_at is not null)
    then raise exception 'legacy completion crossed pair'; end if;

  perform set_config('request.jwt.claim.sub', md5('correction-other')::uuid::text, true);
  if public.fm_task_correction_state(a, day) is not null or exists (select from public.fm_task_corrections) or exists (select from public.fm_active_task_corrections)
    then raise exception 'other user can read'; end if;
  begin
    perform public.fm_record_task_correction(op,'separate_pair',at_time,b,bv,null,a,av);
    raise exception 'cross-owner replay';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'revoke',now(),p_revokes_id => pair);
    raise exception 'cross-owner revoke';
  exception when sqlstate 'PT409' then null; end;
  perform set_config('request.jwt.claim.sub', md5('correction-owner')::uuid::text, true);
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  if exists (select from public.fm_task_corrections) then raise exception 'anonymous read'; end if;
  begin
    perform public.fm_record_task_correction(op,'separate_pair',at_time,a,av,null,b,bv);
    raise exception 'anonymous replay';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{}',true);

  perform public.fm_replace_task_tree(b, '[{"key":"x","title":"見直す","is_action":true}]', '{}');
  delete from public.fm_tasks where id = b;
  if not exists (select from public.fm_task_corrections where id = node_pair)
    or pair is distinct from public.fm_record_task_correction(op,'separate_pair',at_time,a,av,null,b,bv)
    then raise exception 'lost ledger or replay on deletion'; end if;
  rev := public.fm_record_task_correction(rev_op,'revoke',at_time,p_revokes_id => pair);
  if rev is distinct from public.fm_record_task_correction(rev_op,'revoke',at_time,p_revokes_id => pair)
    or exists (select from public.fm_active_task_corrections where id = pair)
    or not exists (select from public.fm_task_corrections where id = rev and revokes_id = pair)
    then raise exception 'revocation was not idempotent'; end if;
  begin
    perform public.fm_record_task_correction(gen_random_uuid(),'revoke',at_time,p_revokes_id => rev);
    raise exception 'revoked a revocation';
  exception when sqlstate 'PT409' then null; end;
  perform public.fm_record_task_correction(gen_random_uuid(),'revoke',at_time,p_revokes_id => latest);
  if not exists (select from public.fm_active_task_corrections where id = first_id)
    then raise exception 'earlier correction was not restored'; end if;
end $$;
reset role;
delete from auth.users where id = md5('correction-owner')::uuid;
do $$ begin
  if exists (select from public.fm_task_corrections where user_id = md5('correction-owner')::uuid)
    then raise exception 'ledger survived account deletion'; end if;
end $$;
rollback;

-- 同じ操作が同時に届いた場合も、先行トランザクションの確定後に同じ ID を返す。
create extension if not exists dblink;
insert into auth.users values (md5('correction-race')::uuid);
insert into public.fm_tasks(user_id,title) values (md5('correction-race')::uuid,'同時操作');
do $$
declare
  owner_id uuid := md5('correction-race')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  write_sql text;
  first_id uuid;
  retry_id uuid;
  pids int[];
  deadline timestamptz := clock_timestamp() + interval '8 seconds';
begin
  select format('select public.fm_record_task_correction(%L,''set_start'',%L,%L,%L,
    p_occurrence => current_date,p_value_at => %L)', gen_random_uuid(), now(), id, updated_at, now())
    into strict write_sql from public.fm_tasks where user_id = owner_id;
  for i in 1..2 loop
    perform dblink_connect('correct' || i, conn);
    pids[i] := (select pid from dblink('correct' || i,'select pg_backend_pid()') as s(pid int));
    perform dblink_exec('correct' || i, format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', owner_id));
  end loop;
  perform dblink_exec('correct1','begin');
  select result into strict first_id from dblink('correct1',write_sql) as s(result uuid);
  perform dblink_send_query('correct2',write_sql);
  while not (pids[1] = any(pg_blocking_pids(pids[2]))) loop
    if clock_timestamp() > deadline then raise exception 'retry did not wait'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('correct1','commit');
  select result into strict retry_id from dblink_get_result('correct2') as s(result uuid);
  perform dblink_disconnect('correct1');
  perform dblink_disconnect('correct2');
  if first_id is distinct from retry_id or (select count(*) from public.fm_task_corrections where user_id = owner_id) <> 1
    then raise exception 'concurrent replay was not idempotent'; end if;
end $$;
delete from auth.users where id = md5('correction-race')::uuid;
