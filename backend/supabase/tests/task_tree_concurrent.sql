-- 別々の接続で実際のロック待ちを確認し、先行処理を確定してから後続の結果を検査する。
create extension if not exists dblink;
insert into auth.users values (md5('tree-race')::uuid);
insert into public.fm_tasks (id, user_id, title)
  select md5('race-task-' || i)::uuid, md5('tree-race')::uuid, '競合' from generate_series(1, 8) i;
insert into public.fm_task_steps (id, user_id, task_id, title)
  select md5('race-step-' || i)::uuid, md5('tree-race')::uuid, md5('race-task-' || i)::uuid, '最初'
  from generate_series(1, 8) i where i <> 7;
insert into public.fm_task_steps (id, user_id, task_id, title, position)
  values (md5('another-step')::uuid, md5('tree-race')::uuid, md5('race-task-6')::uuid, '最後', 1),
         (md5('other-action')::uuid, md5('tree-race')::uuid, md5('race-task-8')::uuid, '残す', 1);
insert into public.fm_task_nodes (id, user_id, task_id, title, is_action, done_criteria)
  select md5('race-goal-' || i)::uuid, md5('tree-race')::uuid, md5('race-task-7')::uuid, '親', false, '基準'
  from generate_series(1, 2) i;

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  pids int[];
  task uuid;
  step uuid;
  save_tree text;
  save_steps text;
  complete text;
  first_sql text;
  second_sql text;
  deadline timestamptz;
  result text;
  version timestamptz;
begin
  for i in 1..2 loop
    perform dblink_connect('tree' || i, conn);
    pids[i] := (select pid from dblink('tree' || i, 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec('tree' || i, format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', md5('tree-race')::uuid));
  end loop;
  for i in 1..8 loop
    task := md5('race-task-' || i)::uuid;
    step := md5('race-step-' || i)::uuid;
    save_tree := format('select fm_replace_task_tree(%L, ''[{"key":"a","title":"木","is_action":true}]'', ''{}'')', task);
    save_steps := format('select id from fm_replace_task_steps(%L, ''[{"title":"旧","minutes":5}]'', '''', ''normal'')', task);
    complete := format('select id from fm_set_step_done(%L, now(), current_date)', step);
    case i
      when 1 then first_sql := save_steps; second_sql := save_tree;
      when 2 then first_sql := save_tree; second_sql := save_steps;
      when 3 then first_sql := complete; second_sql := save_tree;
      when 4 then first_sql := save_tree; second_sql := complete;
      when 5 then
        first_sql := format('select id from fm_upsert_focus_session(%L, %L, 25, now(), null, false)', task, step);
        second_sql := save_tree;
      when 6 then
        first_sql := format('select id from fm_set_node_done(%L, now(), current_date)', step);
        second_sql := format('select id from fm_set_node_done(%L, now(), current_date)', md5('another-step')::uuid);
      when 7 then
        first_sql := 'update fm_task_nodes set parent_id = md5(''race-goal-1'')::uuid
          where id = md5(''race-goal-2'')::uuid returning id';
        second_sql := 'update fm_task_nodes set parent_id = md5(''race-goal-2'')::uuid
          where id = md5(''race-goal-1'')::uuid returning id';
      when 8 then
        select updated_at into strict version from public.fm_tasks where id = task;
        first_sql := format('select fm_edit_task_node(%L,%L,%L,''{"archive":true}'')', task, step, version);
        second_sql := format('select fm_edit_task_node(%L,%L,%L,''{"archive":true}'')', task, md5('other-action')::uuid, version);
    end case;
    perform dblink_exec('tree1', 'begin');
    perform * from dblink('tree1', first_sql) as s(v text);
    perform dblink_send_query('tree2', second_sql);
    deadline := clock_timestamp() + interval '8 seconds';
    while not (pids[1] = any(pg_blocking_pids(pids[2]))) loop
      if clock_timestamp() > deadline then raise exception 'ケース % で後続が待機しない', i; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec('tree1', 'commit');
    select v into result from dblink_get_result('tree2', i <> 7) as s(v text);
    if i = 7 and dblink_error_message('tree2') not like '%invalid task tree parent%'
      then raise exception '並行操作で閉路ができた'; end if;
    perform * from dblink_get_result('tree2') as s(v text);

    if exists (
      select from (select * from public.fm_task_nodes where task_id = task and is_action and archived_at is null) n
        full join (select * from public.fm_task_steps where task_id = task) s using (id)
        where (n.title, n.done_at, n.task_id) is distinct from (s.title, s.done_at, s.task_id)
    ) then raise exception 'ケース % で旧表と木が不一致', i; end if;
    if i in (1, 2, 4, 5) and (select array_agg(title) from public.fm_task_steps where task_id = task)
        is distinct from array[case when i = 2 then '旧' else '木' end]
      then raise exception 'ケース % で入れ替え順が違う', i; end if;
    if i = 3 and (result::jsonb is distinct from '{"conflict":true}'::jsonb
        or not exists (select from public.fm_task_nodes where id = step and done_at is not null))
      then raise exception '先に確定した完了が失われた'; end if;
    if i = 4 and result is not null then raise exception '消えた行動を完了できた'; end if;
    if i = 5 and not exists (select from public.fm_task_nodes n join public.fm_focus_sessions f on f.node_id = n.id
        where n.id = step and n.archived_at is not null and f.step_id is null)
      then raise exception '同時に開始した集中が失われた'; end if;
    if i = 6 and not exists (select from public.fm_tasks where id = task and status = 'done')
      then raise exception '同時完了で親が未完了のまま'; end if;
    if i = 8 and (result::boolean is distinct from false or
        (select array_agg(id) from public.fm_task_steps where task_id = task) is distinct from array[md5('other-action')::uuid])
      then raise exception '同時削除で最後の行動が残らなかった'; end if;
  end loop;
  perform dblink_disconnect('tree1');
  perform dblink_disconnect('tree2');
end $$;
delete from auth.users where id = md5('tree-race')::uuid;
select 'task tree concurrent ok' as result;
