begin;
insert into auth.users values (md5('morning-owner')::uuid), (md5('morning-other')::uuid);
do $$
declare
  u uuid := md5('morning-owner')::uuid;
  other_user uuid := md5('morning-other')::uuid;
  d date := fm_private.group_plan_day(now());
  task uuid := gen_random_uuid();
  step uuid := gen_random_uuid();
  stamp timestamptz;
  at_time timestamptz := date_trunc('minute',now()) + interval '3 minutes';
  ms bigint;
  snapshot jsonb;
  saved jsonb;
  expected jsonb;
  approved jsonb;
  op uuid := gen_random_uuid();
  fixed boolean := fm_private.group_plan_day(at_time + interval '20 minutes') <> d;
begin
  if fixed then at_time := (d + time '12:00') at time zone 'Asia/Tokyo'; end if;
  ms := extract(epoch from at_time) * 1000;
  assert not has_function_privilege('anon','public.fm_save_day_proposal(date,uuid,text,text,jsonb,jsonb)','execute');
  assert not has_table_privilege('authenticated','public.fm_day_proposals','insert,update,delete');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',u::text,true);
  insert into public.fm_profiles(user_id) values(u);
  insert into public.fm_tasks(id, title,planned_at) values (task,'架空の作業',case when fixed then at_time end);
  insert into public.fm_task_nodes(id,task_id,title,is_action) values (step,task,'確認',true);
  select updated_at into stamp from public.fm_tasks where id=task;
  snapshot := jsonb_build_object('profile','{"wake":450,"bedtime":1440}'::jsonb,'timeZone','Asia/Tokyo','through',d,'inputVersion',repeat('d',64),
    'versions',jsonb_build_array(jsonb_build_object('id',task,'updated_at',stamp)),
    'slots',jsonb_build_array(jsonb_build_object('id',step || '/1/' || case when fixed then 'fixed' else 'work' end,
      'taskId',task,'actionId',step,'start',ms,'end',ms+1200000,'fixed',fixed)),
    'remainingMinutes',0,'p_outlooks','[]'::jsonb,'p_assignments',null,
    'p_placements',jsonb_build_array(jsonb_build_object('task_id',task,'step_id',step,'part_index',1,
      'agreed',fixed,'placed_at',at_time,'planned_minutes',20,'load','light')));
  saved := public.fm_save_day_proposal(d,op,repeat('a',64),'draft',null,snapshot);
  assert saved->>'state' = 'draft' and saved->>'version' = '1', saved::text;
  assert not exists (select from public.fm_placements);
  assert public.fm_save_day_proposal(d,op,repeat('a',64),'draft',null,snapshot) = saved;
  assert public.fm_save_day_proposal(d,op,repeat('b',64),'draft',null,snapshot) ? 'error';
  expected := jsonb_build_object('proposalId',saved->'proposalId','version',1,'inputVersion',saved->'inputVersion');
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  assert public.fm_read_day_proposal(d,op,repeat('a',64)) = '{"current":null}'::jsonb;
  assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('a',64),'approve',expected,snapshot) ? 'error';
  assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('a',64),'draft',null,snapshot) ? 'error';
  perform set_config('request.jwt.claim.sub',u::text,true);
  assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('b',64),'approve',expected,
    jsonb_set(snapshot,'{slots,0,start}',to_jsonb(ms+1000))) ? 'error';
  approved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('b',64),'approve',expected,snapshot);
  assert approved->>'state' = 'approved' and approved->>'approvedVersion' = '2', approved::text;
  assert exists (select from public.fm_placements where placed_at = at_time and outcome = 'pending');
  assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('c',64),'approve',expected,snapshot) ? 'error';
  perform public.fm_record_day_decision(d,now(),'[]',null,'[]');
  perform public.fm_record_placements(d,now(),jsonb_set(snapshot->'p_placements','{0,planned_minutes}','5'));
  assert exists (select from public.fm_placements where planned_minutes = 20 and outcome = 'pending');
  -- 完了を取り消すと、承認済みの同じ枠も未完了に戻り、新しい版を再承認できる。
  perform public.fm_set_step_done(step,now(),d);
  assert exists (select from public.fm_placements where step_id = step and outcome = 'done' and done_at is not null);
  update public.fm_placements set outcome = 'pending', done_at = null where step_id = step;
  assert exists (select from public.fm_placements where step_id = step and outcome = 'done' and planned_minutes = 20);
  perform public.fm_set_step_done(step,null,d);
  assert exists (select from public.fm_task_steps where id = step and done_at is null);
  assert exists (select from public.fm_placements where step_id = step and outcome = 'pending' and done_at is null
    and placed_at = at_time and planned_minutes = 20);
  update public.fm_placements set outcome = 'done', done_at = now(), planned_minutes = 5 where step_id = step;
  assert exists (select from public.fm_placements where step_id = step and outcome = 'pending' and planned_minutes = 20);
  select updated_at into stamp from public.fm_tasks where id = task;
  snapshot := jsonb_set(snapshot,'{versions,0,updated_at}',to_jsonb(stamp));
  expected := expected || '{"version":2}';
  saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('5',64),'draft',expected,snapshot);
  assert saved->>'state' = 'draft' and saved->>'version' = '3';
  expected := expected || '{"version":3}';
  approved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('6',64),'approve',expected,snapshot);
  assert approved->>'state' = 'approved' and approved->>'approvedVersion' = '4';
  assert (select count(*) from public.fm_placements where step_id = step and outcome = 'pending') = 1;

  expected := expected || '{"version":4}';
  saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('c',64),'draft',expected,snapshot);
  assert saved->>'state' = 'draft' and saved->'approvedSlots' = approved->'slots';
  expected := expected || '{"version":5}';
  if not fixed then
    snapshot := jsonb_set(jsonb_set(snapshot,'{slots,0,end}',to_jsonb(ms+600000)),
      '{p_placements,0,planned_minutes}','10') || '{"remainingMinutes":10}';
    saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('1',64),'adjust',expected,snapshot);
    assert saved->>'state' = 'draft' and saved->>'remainingMinutes' = '10' and saved->'approvedSlots' = approved->'slots';
    assert exists (select from public.fm_placements where planned_minutes = 20 and outcome = 'pending');
    expected := expected || '{"version":6}';
    approved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('2',64),'approve',expected,snapshot);
    assert approved->>'approvedVersion' = '7';
    assert exists (select from public.fm_placements where planned_minutes = 10 and outcome = 'pending');
    expected := expected || '{"version":7}';
    saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('3',64),'draft',expected,snapshot);
    expected := expected || '{"version":8}';
  end if;
  -- 同じ工程でタスク単位と工程単位の取り下げを独立に試す。
  begin
    assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('8',64),'withdraw',expected,
      jsonb_build_object('actionId',step,'taskId',task)) ? 'error';
    assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('8',64),'withdraw',expected,
      jsonb_build_object('taskId',gen_random_uuid())) ? 'error';
    saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('8',64),'withdraw',expected,
      jsonb_build_object('taskId',task));
    assert saved->'withdrawnTasks' = jsonb_build_array(task) and saved->'withdrawn' = '[]'::jsonb;
    assert saved->'slots' = '[]'::jsonb and saved->'approvedSlots' = '[]'::jsonb and saved->>'state' = 'draft';
    assert fixed or not exists (select from public.fm_placements where task_id = task and outcome = 'pending');
    assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('9',64),'draft',
      expected || jsonb_build_object('version',saved->'version'),snapshot)->>'error' = 'protected_slot';
    raise sqlstate 'FM001';
  exception when sqlstate 'FM001' then null;
  end;
  update public.fm_tasks set title = '変更' where id = task;
  assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('d',64),'approve',expected,snapshot) ? 'error';
  saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('4',64),'withdraw',expected,jsonb_build_object('actionId',step));
  assert saved->'withdrawn' = jsonb_build_array(step) and saved->'slots' = '[]'::jsonb;
  expected := expected || jsonb_build_object('version',saved->'version');
  saved := public.fm_save_day_proposal(d,gen_random_uuid(),repeat('e',64),'withdraw',expected,'{}');
  assert saved->>'state' = 'withdrawn' and saved->'approvedSlots' = '[]'::jsonb;
  assert fixed or not exists (select from public.fm_placements where outcome = 'pending');
  assert public.fm_save_day_proposal(d,gen_random_uuid(),repeat('f',64),'approve',expected,snapshot) ? 'error';
end $$;
rollback;

-- 別端末が同じ版を承認しても、ロック待ちのあと再検査して二重に公開しない。
create extension if not exists dblink;
insert into auth.users values (md5('day-proposal-race')::uuid);
insert into public.fm_profiles(user_id) values (md5('day-proposal-race')::uuid);
do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  d date := fm_private.group_plan_day(now());
  snapshot jsonb := jsonb_build_object('timeZone','Asia/Tokyo','through',d,'inputVersion',repeat('d',64),
    'profile','{"wake":450,"bedtime":1440}'::jsonb,'versions','[]'::jsonb,'slots','[]'::jsonb,
    'remainingMinutes',0,'p_outlooks','[]'::jsonb,'p_assignments',null,'p_placements','[]'::jsonb);
  first_plan jsonb;
  approve text;
  result jsonb;
  pids int[];
  deadline timestamptz;
begin
  for i in 1..2 loop
    perform dblink_connect('morning' || i, conn);
    pids[i] := (select pid from dblink('morning' || i, 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec('morning' || i, format('set role authenticated; set statement_timeout = ''10s'';
      set request.jwt.claim.sub = %L', md5('day-proposal-race')::uuid));
  end loop;
  select v into first_plan from dblink('morning1', format(
    'select fm_save_day_proposal(%L,gen_random_uuid(),repeat(''a'',64),''draft'',null,%L)',d,snapshot)) as r(v jsonb);
  approve := format('select fm_save_day_proposal(%L,gen_random_uuid(),repeat(''b'',64),''approve'',%L,%L)',
    d,jsonb_build_object('proposalId',first_plan->'proposalId','version',1,'inputVersion',first_plan->'inputVersion'),snapshot);
  perform dblink_exec('morning1','begin');
  select v into result from dblink('morning1',approve) as r(v jsonb);
  assert result->>'state' = 'approved', result::text;
  perform dblink_send_query('morning2',approve);
  deadline := clock_timestamp() + interval '8 seconds';
  while not (pids[1] = any(pg_blocking_pids(pids[2]))) loop
    if clock_timestamp() > deadline then raise exception '承認が直列化されなかった'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('morning1','commit');
  select v into result from dblink_get_result('morning2') as r(v jsonb);
  assert result->>'error' = 'proposal_changed', result::text;
  perform dblink_disconnect('morning1');
  perform dblink_disconnect('morning2');
end $$;
delete from auth.users where id = md5('day-proposal-race')::uuid;
