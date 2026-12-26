\set ON_ERROR_STOP on
create extension if not exists dblink;

insert into auth.users select md5('request-' || person)::uuid
  from unnest(array['owner','sender','recipient','pending','former','other']) person;
insert into fm_group_groups(id, name) values
  (md5('request-team')::uuid, '分担'), (md5('request-second')::uuid, '別のチーム');
insert into fm_group_memberships(group_id,user_id,role,status)
  select md5('request-team')::uuid, md5('request-' || person)::uuid,
    case when person = 'owner' then 'owner' else 'member' end,
    case person when 'pending' then 'pending' when 'former' then 'left' else 'active' end
  from unnest(array['owner','sender','recipient','pending','former']) person;
insert into fm_group_memberships(group_id,user_id,role,status)
  select md5('request-second')::uuid, md5('request-' || person)::uuid, 'owner', 'active'
  from unnest(array['sender','recipient']) person;

begin;
set local role authenticated;
create function pg_temp.login(person uuid) returns text language sql as
$$ select set_config('request.jwt.claim.sub', person::text, true) $$;
create function pg_temp.reject(cmd text, expected text, ids uuid[] default '{}', choice text default null)
returns void language plpgsql as $$
begin
  begin
    execute cmd using ids[1], ids[2], ids[3], ids[4], choice;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception '拒否されなかった操作 %', cmd;
end $$;

do $$
declare
  grp uuid := md5('request-team')::uuid; other_grp uuid := md5('request-second')::uuid;
  sender uuid := md5('request-sender')::uuid; recipient uuid := md5('request-recipient')::uuid;
  owner_id uuid := md5('request-owner')::uuid; actor uuid; task uuid := gen_random_uuid();
  personal uuid := gen_random_uuid(); done uuid := gen_random_uuid(); req uuid := gen_random_uuid();
  create_req text := 'select fm_group_request_task($1,$2,$3,$4)';
  resolve_req text := 'select fm_group_resolve_task_request($1,$2,$3,$5)';
  choice text;
begin
  perform pg_temp.login(sender);
  insert into fm_group_tasks(id, group_id, title, scope, status) values
    (task,grp,'確認','team','doing'), (personal,grp,'自分の準備','personal','todo'), (done,grp,'完了','team','done');
  perform pg_temp.reject(create_req, 'PT409', array[grp,personal,recipient,req]);
  perform pg_temp.reject(create_req, 'PT409', array[grp,done,recipient,req]);
  perform pg_temp.reject(create_req, 'PT409', array[other_grp,task,recipient,req]);
  perform pg_temp.reject('insert into fm_group_task_requests(id) values ($1)', '42501', array[req]);
  perform pg_temp.reject('update fm_group_task_requests set status=''accepted''', '42501');
  perform pg_temp.reject('delete from fm_group_task_requests', '42501');
  foreach actor in array array[md5('request-pending')::uuid,md5('request-former')::uuid,md5('request-other')::uuid] loop
    perform pg_temp.reject(create_req, 'PT409', array[grp,task,actor,req]);
  end loop;
  perform fm_group_request_task(grp,task,recipient,req);
  perform fm_group_request_task(grp,task,recipient,req);
  if (select count(*) from fm_group_task_requests where task_id=task and status='pending'
      and requested_by=sender and user_id=recipient and id=req) <> 1
    or exists (select from fm_group_task_assignments where task_id=task) then
    raise exception '同じ依頼を再送しても担当なしで1件だけ待つ'; end if;
  perform pg_temp.reject(create_req, 'PT409', array[grp,task,owner_id,gen_random_uuid()]);
  perform pg_temp.reject(create_req, 'PT409', array[grp,task,owner_id,req]);
  perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], 'accepted');
  perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], 'declined');
  perform pg_temp.login(owner_id);
  foreach choice in array array['accepted','declined','withdrawn'] loop
    perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], choice);
  end loop;
  foreach actor in array array[md5('request-pending')::uuid,md5('request-former')::uuid,md5('request-other')::uuid] loop
    perform pg_temp.login(actor);
    if exists (select from fm_group_task_requests where group_id=grp) then raise exception '非所属に依頼が見えた'; end if;
    perform pg_temp.reject('select fm_group_request_options($1)', '42501', array[grp]);
    perform pg_temp.reject(create_req, '42501', array[grp,task,recipient,req]);
    perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], 'accepted');
  end loop;
  perform pg_temp.login(recipient);
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  if exists (select from fm_group_task_requests) then raise exception '匿名に依頼が見えた'; end if;
  perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], 'accepted');
  perform set_config('request.jwt.claims','{}',true);
  if not exists (select from fm_group_task_requests where id=req) then raise exception '候補に依頼が見えない'; end if;
  perform pg_temp.reject(resolve_req, 'PT409', array[other_grp,task,req], 'accepted');
  perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], 'withdrawn');
  perform pg_temp.reject(resolve_req, '23514', array[grp,task,req], 'pending');
  perform fm_group_resolve_task_request(grp,task,req,'declined');
  perform pg_temp.reject(resolve_req, 'PT409', array[grp,task,req], 'accepted');
  perform pg_temp.login(sender);
  perform pg_temp.reject(create_req, 'PT409', array[grp,task,recipient,req]);
  perform pg_temp.reject(create_req, 'PT409', array[grp,task,recipient,gen_random_uuid()]);
  if fm_group_request_options(grp) is distinct from jsonb_build_array(jsonb_build_object(
      'task_id',task,'user_ids',array[least(sender,owner_id),greatest(sender,owner_id)])) then
    raise exception '再提案の候補が違うか、返答の履歴を公開している'; end if;
  perform pg_temp.login(owner_id);
  perform pg_temp.reject(create_req, 'PT409', array[grp,task,recipient,gen_random_uuid()]);
  perform pg_temp.login(sender);
  perform fm_group_request_task(grp,task,owner_id,md5('different-recipient')::uuid);
  perform fm_group_resolve_task_request(grp,task,md5('different-recipient')::uuid,'withdrawn');
  task := gen_random_uuid();
  insert into fm_group_tasks(id, group_id, title, scope, status) values (task,grp,'別の確認','team','todo');
  req := gen_random_uuid();
  perform fm_group_request_task(grp,task,recipient,req);
  perform fm_group_resolve_task_request(grp,task,req,'withdrawn');
  perform fm_group_request_task(grp,task,recipient,md5('next-request')::uuid);
  perform pg_temp.login(recipient);
  perform pg_temp.reject(resolve_req, 'PT409', array[grp,task,req], 'accepted');
  if exists (select from fm_group_task_assignments where task_id=task) then raise exception '見送り・撤回で担当が付いた'; end if;
  req := md5('next-request')::uuid;
  perform fm_group_resolve_task_request(grp,task,req,'accepted');
  perform pg_temp.reject(resolve_req, 'PT409', array[grp,task,req], 'accepted');
  perform pg_temp.reject(create_req, 'PT409', array[grp,task,owner_id,gen_random_uuid()]);
  if (select array_agg(user_id) from fm_group_task_assignments where task_id=task) is distinct from array[recipient]
      or exists (select from fm_group_task_requests where task_id=task) then
    raise exception '本人が引き受けた1件だけを担当にし、終了した依頼を一覧に出さない'; end if;
  reset role;
  if (select array_agg(status order by status) from fm_group_task_requests where task_id=task)
      is distinct from array['accepted','withdrawn'] or not exists (
        select from fm_group_task_requests where group_id=grp and user_id=recipient and status='declined'
      ) then raise exception '返答が保存されなかった'; end if;
  set local role authenticated;
  delete from fm_group_task_assignments where task_id=task;
  perform pg_temp.reject(resolve_req, 'PT409', array[grp,task,req], 'accepted');
  foreach choice in array array['direct','assigned','completed','edited','sender','recipient'] loop
    perform pg_temp.login(sender);
    req := gen_random_uuid();
    perform fm_group_request_task(grp,task,recipient,req);
    case choice
      when 'direct' then
        insert into fm_group_task_assignments(task_id,user_id) values (task,owner_id);
        delete from fm_group_task_assignments where task_id=task;
      when 'assigned' then
        perform fm_group_assign_task(grp,task,owner_id,true);
        delete from fm_group_task_assignments where task_id=task;
      when 'completed' then
        update fm_group_tasks set status='done' where id=task;
        update fm_group_tasks set status='doing' where id=task;
      when 'edited' then update fm_group_tasks set due_at='2026-12-28' where id=task;
      else
        actor := case choice when 'sender' then sender else recipient end;
        perform pg_temp.login(actor);
        perform fm_group_set_membership(grp,actor,'left');
        reset role;
        update fm_group_memberships set status='active' where group_id=grp and user_id=actor;
        set local role authenticated;
    end case;
    perform pg_temp.login(recipient);
    perform pg_temp.reject(resolve_req, 'PT409', array[grp,task,req], 'accepted');
    if exists (select from fm_group_task_requests where task_id=task)
      or exists (select from fm_group_task_assignments where task_id=task) then
      raise exception '以前の依頼が復活した %', choice; end if;
  end loop;
  perform pg_temp.login(sender);
  req := gen_random_uuid();
  perform fm_group_request_task(grp,task,sender,req);
  if exists (select from fm_group_task_assignments where task_id=task) then raise exception '自分への依頼が自動確定した'; end if;
  perform pg_temp.login(owner_id);
  update fm_group_groups set status='stopped' where id=grp;
  perform pg_temp.login(sender);
  perform pg_temp.reject(create_req, '42501', array[grp,task,recipient,gen_random_uuid()]);
  perform pg_temp.reject(resolve_req, '42501', array[grp,task,req], 'accepted');
  if exists (select from fm_group_task_requests where group_id=grp) then raise exception '停止中の依頼が見えた'; end if;
end $$;

do $$
declare
  grp uuid := md5('request-second')::uuid; stopped uuid := md5('request-team')::uuid;
  sender uuid := md5('request-sender')::uuid; recipient uuid := md5('request-recipient')::uuid;
  open_task uuid := gen_random_uuid(); taken uuid := gen_random_uuid(); req uuid := gen_random_uuid();
  homework uuid; routine uuid; other_type uuid := '00000000-0000-0000-0000-000000000000';
  read_history text := 'select fm_group_distribution_history($1)';
  actor uuid; experienced jsonb;
begin
  perform pg_temp.login(sender);
  select id into strict homework from fm_group_task_types where group_id=grp and name='宿題';
  select id into strict routine from fm_group_task_types where group_id=grp and name='定例';
  if fm_group_distribution_history(grp) is distinct from '{"accepted":[],"experienced":[]}'::jsonb then
    raise exception '別のチームの引き受けが混ざった'; end if;
  insert into fm_group_tasks(id,group_id,title,scope,type_id) values
    (open_task,grp,'担当待ち','team',homework), (taken,grp,'依頼する仕事','team',homework),
    (gen_random_uuid(),grp,'種類を選ばない仕事','team',other_type), (gen_random_uuid(),grp,'未経験の種類','team',routine);
  insert into fm_group_tasks(id,group_id,title,scope,type_id,status) values
    (md5('done-other')::uuid,grp,'種類なしの完了','team',other_type,'done'),
    (md5('doing-routine')::uuid,grp,'途中の仕事','team',routine,'doing'),
    (md5('done-personal')::uuid,grp,'個人の完了','personal',homework,'done');
  insert into fm_group_task_assignments(task_id,user_id) values
    (md5('done-other')::uuid,sender), (md5('doing-routine')::uuid,sender);
  perform fm_group_request_task(grp,taken,recipient,req);
  perform pg_temp.login(recipient);
  perform fm_group_resolve_task_request(grp,taken,req,'accepted');
  if fm_group_distribution_history(grp) is distinct from jsonb_build_object(
      'accepted', jsonb_build_array(jsonb_build_object('user_id',recipient,'count',1)), 'experienced', '[]'::jsonb) then
    raise exception '終えていない仕事を経験に数えたか、引き受けを数えなかった'; end if;
  update fm_group_tasks set status='done' where id=taken;
  reset role;
  insert into fm_group_task_requests(id,group_id,task_id,requested_by,user_id,status,resolved_at)
    select gen_random_uuid(),grp,taken,sender,person,choice,now() - age from (values
      (recipient,'accepted',interval '27 days'), (recipient,'accepted',interval '29 days'), (sender,'accepted',interval '29 days'),
      (sender,'declined',interval '1 day'), (sender,'withdrawn',interval '1 day'), (sender,'superseded',interval '1 day')
    ) as history(person,choice,age);
  set local role authenticated;
  perform pg_temp.login(sender);
  experienced := jsonb_build_array(jsonb_build_object('task_id',open_task,'user_ids',jsonb_build_array(recipient)));
  if fm_group_distribution_history(grp) is distinct from jsonb_build_object(
      'accepted', jsonb_build_array(jsonb_build_object('user_id',recipient,'count',2)), 'experienced', experienced) then
    raise exception '直近28日の引き受けの件数か、同じ種類を終えた人が違う %', fm_group_distribution_history(grp); end if;
  foreach actor in array array[md5('request-owner')::uuid,md5('request-pending')::uuid,md5('request-other')::uuid] loop
    perform pg_temp.login(actor);
    perform pg_temp.reject(read_history, '42501', array[grp]);
  end loop;
  perform pg_temp.login(sender);
  perform pg_temp.reject(read_history, '42501', array[stopped]);
  perform set_config('request.jwt.claims','{"is_anonymous":true}',true);
  perform pg_temp.reject(read_history, '42501', array[grp]);
  perform set_config('request.jwt.claims','{}',true);
  perform fm_group_set_membership(grp,recipient,'removed');
  if fm_group_distribution_history(grp) is distinct from '{"accepted":[],"experienced":[]}'::jsonb then
    raise exception '脱退した人の引き受けか経験が残った'; end if;
end $$;
set local role anon;
select pg_temp.reject('select fm_group_distribution_history(null)', '42501');
select pg_temp.reject('select * from fm_group_task_requests', '42501');
select pg_temp.reject('select fm_group_request_task(null,null,null,null)', '42501');
select pg_temp.reject('select fm_group_resolve_task_request(null,null,null,null)', '42501');
rollback;

insert into fm_group_connector_connections(group_id,provider,workspace_id,workspace_name,bot_user_id,channel_id,channel_name,revision)
  values (md5('request-team')::uuid,'slack','TREQ','work','UBOT','CREQ','channel',1);
insert into fm_private.group_slack_members(group_id,slack_user_id,user_id)
  values (md5('request-team')::uuid,'URECIPIENT',md5('request-recipient')::uuid);

do $$
declare
  grp uuid := md5('request-team')::uuid; sender uuid := md5('request-sender')::uuid;
  recipient uuid := md5('request-recipient')::uuid; task uuid; req uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  first_pid int; second_pid int; operation text; second_query text; deadline timestamptz;
  action_ref uuid; slack_reply text;
  expected uuid[];
begin
  perform dblink_connect('first', conn);
  perform dblink_connect('second', conn);
  first_pid := (select pid from dblink('first', 'select pg_backend_pid()') as s(pid int));
  second_pid := (select pid from dblink('second', 'select pg_backend_pid()') as s(pid int));
  perform dblink_exec('first', format('set role authenticated; set request.jwt.claim.sub = %L', sender));
  perform dblink_exec('second', format('set role authenticated; set statement_timeout = ''15s'';
    set request.jwt.claim.sub = %L', recipient));
  foreach operation in array array['request','withdraw','direct','assign','complete','accept','slack_first','web_first','leave'] loop
    task := gen_random_uuid();
    req := gen_random_uuid();
    perform dblink_exec('first', format('insert into fm_group_tasks(id,group_id,title,scope)
      values (%L,%L,''準備'',''team'')',task,grp));
    if operation = 'request' then perform dblink_exec('first', 'begin'); end if;
    perform * from dblink('first', format('select fm_group_request_task(%L,%L,%L,%L)',grp,task,recipient,req)) as s(v uuid);
    if operation in ('slack_first','web_first') then
      perform dblink_exec('first', 'set role service_role');
      select v into strict action_ref from dblink('first', format(
        'select action_id from fm_group_task_notice(%L,%L,%L,''slack'')',grp,req,sender)) as s(v uuid);
      perform dblink_exec('first', 'set role authenticated');
      slack_reply := format('select fm_group_connector_slack_action(''TREQ'',''CREQ'',''URECIPIENT'',
        ''task_accept'',%L,clock_timestamp())->>''status''',action_ref);
    end if;
    if operation <> 'request' then perform dblink_exec('first', 'begin'); end if;
    second_query := format('select fm_group_resolve_task_request(%L,%L,%L,''accepted'')',grp,task,req);
    expected := null;
    case operation
      when 'request' then
        second_query := format('select fm_group_request_task(%L,%L,%L,%L)',grp,task,sender,gen_random_uuid());
      when 'withdraw' then
        perform * from dblink('first', format('select fm_group_resolve_task_request(%L,%L,%L,''withdrawn'')',grp,task,req)) as s(v text);
      when 'direct' then
        perform dblink_exec('first', format('insert into fm_group_task_assignments(task_id,user_id) values (%L,%L)',task,sender));
        expected := array[sender];
      when 'assign' then
        perform * from dblink('first', format('select fm_group_assign_task(%L,%L,%L,true)',grp,task,sender)) as s(v text);
        expected := array[sender];
      when 'complete' then
        perform dblink_exec('first', format('update fm_group_tasks set status=''done'' where id=%L', task));
      when 'accept' then
        perform dblink_exec('first', format('set local request.jwt.claim.sub = %L', recipient));
        perform * from dblink('first', second_query) as s(v text);
        expected := array[recipient];
      when 'slack_first' then
        perform dblink_exec('first', 'set local role service_role');
        if (select v from dblink('first',slack_reply) as s(v text)) is distinct from 'accepted'
          then raise exception 'Slack で先に引き受けられない'; end if;
        expected := array[recipient];
      when 'web_first' then
        perform * from dblink('first', format('select fm_group_resolve_task_request(%L,%L,%L,''withdrawn'')',grp,task,req)) as s(v text);
        perform dblink_exec('second', 'set role service_role');
        second_query := slack_reply;
      when 'leave' then
        perform * from dblink('first', format('select fm_group_set_membership(%L,%L,''left'')',grp,sender)) as s(v text);
    end case;
    perform dblink_send_query('second', second_query);
    deadline := clock_timestamp() + interval '10 seconds';
    while not (first_pid = any(pg_blocking_pids(second_pid))) loop
      if clock_timestamp() > deadline then raise exception '先の操作を待たなかった %', operation; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('first', 'commit');
    begin
      perform * from dblink_get_result('second') as s(v text);
      raise exception '先の操作が確定した後で古い依頼を反映した %', operation;
    exception when sqlstate 'PT409' then null;
    end;
    perform * from dblink_get_result('second') as s(v text);
    if operation = 'web_first' then perform dblink_exec('second', 'set role authenticated'); end if;
    if (select array_agg(user_id) from fm_group_task_assignments where task_id=task) is distinct from expected
      or (exists (select from fm_group_task_requests where task_id=task and status='pending')) <> (operation='request')
    then raise exception '競合時に最初の操作の結果が保たれなかった %', operation; end if;
  end loop;
  perform dblink_disconnect('first');
  perform dblink_disconnect('second');
end $$;

delete from fm_group_connector_connections where group_id = md5('request-team')::uuid and provider = 'slack';
