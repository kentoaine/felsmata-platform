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

-- 欠損記録の書き込みが失敗した場合に削除ごと取り消されることを確かめる。
create function pg_temp.fail_missing_link() returns trigger language plpgsql as $$
begin
  raise sqlstate 'FM001' using message = 'missing record failed';
end $$;
create trigger fail_missing_link before update on public.fm_task_links
  for each row when (new.id = md5('op-41')::uuid and new.from_missing)
  execute function pg_temp.fail_missing_link();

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
  assert (select count(*) from public.fm_current_task_links where from_task = md5('link-5')::uuid
    or to_task = md5('link-5')::uuid) = 2;
  delete from public.fm_tasks where id = md5('link-2')::uuid;
  assert (select count(id) from public.fm_task_links) = 5;
  assert (select count(*) from public.fm_current_task_links where state = 'unknown' and prerequisite = 'unknown') = 2;
  assert not exists (select from public.fm_tasks where status = 'done');
end $$;
insert into public.fm_tasks (id,title)
  select md5('link-' || i)::uuid, '架空のタスク' from generate_series(10,31) i;

-- 木の版が変わっても、タスク全体の完了と一工程の完了を区別する。
do $$
declare
  task uuid := md5('link-10')::uuid;
  step uuid;
begin
  perform public.fm_replace_task_tree(task, '[
    {"key":"a","title":"準備","is_action":true},{"key":"b","title":"提出","is_action":true}]');
  select id into strict step from public.fm_task_nodes where task_id = task and title = '準備';
  -- 旧工程の暗黙の順序も、別の木を経由する閉路の一部になる。
  assert pg_temp.link(18,10,24,'before',src => (select id from public.fm_task_nodes
    where task_id = task and title = '提出')) = 'confirmed';
  assert pg_temp.link(19,24,10,'before',dst => step) = 'link_cycle';
  assert pg_temp.link(20,10,11,'before') = 'confirmed';
  update public.fm_tasks set title = '変更後' where id = task;
  update public.fm_tasks set due_at = now() + interval '1 day' where id = md5('link-11')::uuid;
  assert exists (select from public.fm_current_task_links l
    join public.fm_tasks a on a.id = l.from_task join public.fm_tasks b on b.id = l.to_task
    where l.id = md5('op-20')::uuid and l.from_version = a.updated_at and l.to_version = b.updated_at
      and prerequisite = 'pending');
  perform public.fm_set_step_done(step,now(),current_date);
  assert exists (select from public.fm_current_task_links where id = md5('op-20')::uuid and prerequisite = 'pending');
  perform public.fm_complete_task(task,'{}');
  assert exists (select from public.fm_current_task_links where id = md5('op-20')::uuid and prerequisite = 'satisfied');
end $$;

do $$
declare
  claim jsonb := '{"occurrence":"1","outcomeId":"report","acceptance":"sent"}';
  proof jsonb := jsonb_build_object('source','owner','from',claim,'to',claim);
  other jsonb := replace(proof::text,'report','other')::jsonb;
begin
  assert pg_temp.link(21,12,13,'same',jsonb_set(proof,'{to,occurrence}','"2"')) = 'rejected';
  update public.fm_tasks set title = '変更後' where id = md5('link-12')::uuid;
  assert pg_temp.link(22,12,13,'same',proof) = 'candidate';

  -- 競合する記録を先に取り消しても、後に取り消しても結論は変わらない。
  assert pg_temp.link(30,14,15,'same',proof) = 'confirmed';
  assert pg_temp.link(31,15,16,'same',other) = 'candidate';
  assert pg_temp.link(30,14,15,'same',proof) = 'candidate';
  assert public.fm_remove_task_link(md5('op-31')::uuid);
  assert pg_temp.link(30,14,15,'same',proof) = 'confirmed';
  assert pg_temp.link(32,18,19,'same',other) = 'confirmed';
  assert public.fm_remove_task_link(md5('op-32')::uuid);
  assert pg_temp.link(33,17,18,'same',proof) = 'confirmed';

  -- 競合中に追加した依存で閉路ができる間は復帰させない。
  assert pg_temp.link(34,15,16,'same',other) = 'candidate';
  assert pg_temp.link(35,14,15,'before') = 'confirmed';
  assert public.fm_remove_task_link(md5('op-34')::uuid);
  assert pg_temp.link(30,14,15,'same',proof) = 'candidate';
  assert public.fm_remove_task_link(md5('op-35')::uuid);
  assert pg_temp.link(30,14,15,'same',proof) = 'confirmed';
  assert pg_temp.link(36,18,19,'same',other) = 'candidate';
  delete from public.fm_tasks where id = md5('link-19')::uuid;
  assert pg_temp.link(33,17,18,'same',proof) = 'confirmed';
end $$;

do $$
declare
  task uuid := md5('link-20')::uuid;
  step uuid;
  parent uuid;
  first_step uuid;
begin
  perform public.fm_replace_task_tree(task, '[
    {"key":"g","title":"目標","is_action":false,"done_criteria":"提出済み"},
    {"key":"a","title":"準備","is_action":true,"after":[]},
    {"key":"b","title":"提出","parent_key":"g","is_action":true,"after":["a"]}]');
  select id,parent_id,after_ids[1] into strict step,parent,first_step
    from public.fm_task_nodes where task_id = task and title = '提出';
  assert pg_temp.link(40,20,21,'requires',src => step) = 'confirmed';
  perform public.fm_replace_task_tree(task, '[{"key":"c","title":"確認","is_action":true}]');
  assert (select count(*) from public.fm_task_nodes where id in (step,parent,first_step)
    and origin = 'ai' and archived_at is null) = 3;
  assert exists (select from public.fm_task_nodes where id = step and parent_id = parent and after_ids = array[first_step]);
  assert exists (select from public.fm_current_task_links where from_node = step and prerequisite = 'pending');
  assert pg_temp.link(42,20,21,'before',src => first_step) = 'confirmed';
  update public.fm_task_nodes set archived_at = now() where id = step;
  assert exists (select from public.fm_current_task_links where from_node = step and from_missing and state = 'unknown');
  delete from public.fm_tasks where id = task;
  assert exists (select from public.fm_current_task_links where from_node = first_step and from_task = task
    and from_missing and not to_missing and prerequisite = 'unknown');

  assert pg_temp.link(41,22,23,'before') = 'confirmed';
  begin
    delete from public.fm_tasks where id = md5('link-22')::uuid;
    raise exception '欠損を記録できないのに削除された';
  exception when sqlstate 'FM001' then null;
  end;
  assert pg_temp.link(41,22,23,'before') = 'confirmed';
end $$;

-- 移動後の通し番号で「一 → 別の木 → 二」を検査し、循環する操作だけを戻す。
do $$
declare
  task uuid := md5('link-25')::uuid;
  steps uuid[];
  stamp timestamptz;
begin
  perform public.fm_replace_task_tree(task, '[
    {"key":"a","title":"一","is_action":true},
    {"key":"b","title":"二","is_action":true},
    {"key":"c","title":"三","is_action":true}]');
  select array_agg(id order by position) into steps from public.fm_task_steps where task_id = task;
  select updated_at into stamp from public.fm_tasks where id = task;
  assert pg_temp.link(50,25,26,'before',src => steps[1]) = 'confirmed';
  assert pg_temp.link(51,26,25,'before',dst => steps[2]) = 'confirmed';
  begin
    perform public.fm_edit_task_node(task,steps[2],stamp,'{"position":0}');
    raise exception '循環する並べ替えが保存された';
  exception when sqlstate 'FML01' then null;
  end;
  assert (select array_agg(id order by position) from public.fm_task_steps where task_id = task) = steps;
  assert public.fm_edit_task_node(task,steps[3],stamp,'{"position":1}');
  assert (select array_agg(id order by position) from public.fm_task_steps where task_id = task)
    = array[steps[1],steps[3],steps[2]];
end $$;

-- 先行工程 → 目標 → 別の木 → 先行工程。新しい子は明示順・既定順のどちらでも検査する。
do $$
declare
  task uuid := md5('link-27')::uuid;
  goal uuid;
  earlier uuid;
  stamp timestamptz;
begin
  perform public.fm_replace_task_tree(task, '[
    {"key":"a","title":"先行","is_action":true,"after":[]},
    {"key":"g","title":"目標","is_action":false,"done_criteria":"提出済み"},
    {"key":"b","title":"原稿","parent_key":"g","is_action":true,"after":[]}]');
  select id into strict goal from public.fm_task_nodes where task_id = task and not is_action;
  select id into strict earlier from public.fm_task_nodes where task_id = task and title = '先行';
  select updated_at into stamp from public.fm_tasks where id = task;
  assert pg_temp.link(52,27,28,'before',src => goal) = 'confirmed';
  assert pg_temp.link(53,28,27,'before',dst => earlier) = 'confirmed';
  begin
    perform public.fm_replace_task_tree(task,jsonb_build_array(jsonb_build_object(
      'key','x','title','差替え','is_action',true,'parent_id',goal,'after',jsonb_build_array(earlier))));
    raise exception '循環する再分解が保存された';
  exception when sqlstate 'FML01' then null;
  end;
  begin
    perform public.fm_edit_task_node(task,null,stamp,jsonb_build_object('parent_id',goal,'title','追加','is_action',true));
    raise exception '循環する本人の追加が保存された';
  exception when sqlstate 'FML01' then null;
  end;
  assert (select count(*) from public.fm_task_nodes where task_id = task and archived_at is null) = 3;
  assert exists (select from public.fm_task_nodes where task_id = task and title = '原稿');
  assert (select updated_at from public.fm_tasks where id = task) = stamp;
end $$;

-- 本人の明言の競合中に再分解しても、競合解除時の再評価に必要な元の ID が残る。
do $$
declare
  task uuid := md5('link-29')::uuid;
  a uuid;
  b uuid;
  c uuid;
  claim jsonb := '{"occurrence":"1","outcomeId":"report","acceptance":"sent","scope":"cover"}';
  proof jsonb := jsonb_build_object('source','owner','from',claim,'to',claim);
begin
  for i in 29..31 loop
    perform public.fm_replace_task_tree(md5('link-' || i)::uuid, '[{"key":"x","title":"表紙","is_action":true}]');
  end loop;
  select id into strict a from public.fm_task_nodes where task_id = task;
  select id into strict b from public.fm_task_nodes where task_id = md5('link-30')::uuid;
  select id into strict c from public.fm_task_nodes where task_id = md5('link-31')::uuid;
  assert pg_temp.link(54,29,30,'same',proof,a,b) = 'confirmed';
  assert pg_temp.link(55,30,31,'same',replace(proof::text,'report','other')::jsonb,b,c) = 'candidate';
  assert not exists (select from public.fm_current_task_links where from_node = a);
  perform public.fm_replace_task_tree(task,'[{"key":"y","title":"目次","is_action":true}]');
  assert public.fm_remove_task_link(md5('op-55')::uuid);
  assert exists (select from public.fm_current_task_links where from_node = a and to_node = b and state = 'confirmed');
end $$;

select set_config('request.jwt.claim.sub', md5('links-b')::uuid::text, true);
do $$ begin
  assert not exists (select id from public.fm_task_links);
  assert not exists (select from public.fm_protected_link_nodes);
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
