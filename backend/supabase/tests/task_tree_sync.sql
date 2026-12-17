begin;
insert into auth.users values (md5('sync-owner')::uuid), (md5('sync-peer')::uuid);
insert into public.fm_profiles (user_id, onboarded_at) values (md5('sync-peer')::uuid, now());
do $$ begin
  if not exists (
    select from pg_proc p join pg_roles r on r.oid = p.proowner
    where p.oid = 'fm_private.sync_linked_done()'::regprocedure and p.prosecdef
      and not r.rolsuper and not r.rolbypassrls
      and not exists (
        select from pg_class c where c.oid in ('public.fm_tasks'::regclass, 'public.fm_task_steps'::regclass,
          'public.fm_task_nodes'::regclass, 'public.fm_group_task_links'::regclass)
          and (c.relowner <> p.proowner or not c.relrowsecurity or c.relforcerowsecurity)
      )
  ) or (select prosecdef from pg_proc where oid = 'fm_private.complete_linked_steps()'::regprocedure)
    then raise exception '共有完了の関数または表の権限が想定と違う'; end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('sync-owner')::uuid::text, true);

create function pg_temp.check_legacy_tree(task uuid, expected int) returns void language plpgsql as $$
begin
  if (select count(*) from public.fm_task_steps where task_id = task) <> expected
    or exists (
      select from (select * from public.fm_task_steps where task_id = task) s
        full join (select * from public.fm_task_nodes where task_id = task and is_action and archived_at is null) n using (id)
      where (s.title, s.user_id, s.phase_id, s.done_at, s.position)
        is distinct from (n.title, n.user_id, n.parent_id, n.done_at, n.position)
    ) or exists (
      select from (select * from public.fm_task_phases where task_id = task) p
        full join (select * from public.fm_task_nodes where task_id = task and not is_action and archived_at is null) n using (id)
      where (p.title, p.user_id, p.phase_key, coalesce(nullif(p.todo, ''), p.title), p.position)
        is distinct from (n.title, n.user_id, n.phase_key, n.done_criteria, n.position)
    ) then raise exception '旧表と木の内容が一致しない'; end if;
end $$;

do $$
declare
  route text;
  task uuid;
  step uuid;
  after_done text[];
  after_undo text[];
  tomorrow public.fm_placements%rowtype;
  assignment public.fm_day_assignments%rowtype;
begin
  foreach route in array array['/steps', 'fm_set_node_done'] loop
    insert into public.fm_tasks (title) values ('日をまたぐ最後の行動') returning id into task;
    insert into public.fm_task_steps (task_id, title) values (task, '最後の一歩') returning id into step;
    insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at) values
      (task, step, current_date, 'normal', now()), (task, step, current_date + 1, 'normal', now() + interval '1 day');
    select * into strict tomorrow from public.fm_placements where step_id = step and plan_date = current_date + 1;
    insert into public.fm_day_assignments (task_id, plan_date, minutes, action_count)
      values (task, current_date + 1, 25, 1) returning * into assignment;

    if route = '/steps' then
      perform public.fm_set_step_done(step, now(), current_date);
      update public.fm_tasks set status = 'done', completed_at = now() where id = task;
    else
      perform public.fm_set_node_done(step, now(), current_date);
    end if;
    perform pg_temp.check_legacy_tree(task, 1);
    select array_agg(outcome order by plan_date) into after_done from public.fm_placements where step_id = step;
    if not exists (select from public.fm_tasks where id = task and status = 'done' and completed_at = now())
      or not exists (select from public.fm_placements where step_id = step and plan_date = current_date and done_at = now())
      then raise exception '% 経由で最後の行動と当日の配置を完了できない', route; end if;

    if route = '/steps' then
      perform public.fm_set_step_done(step, null, current_date);
      update public.fm_tasks set status = 'open', completed_at = null where id = task;
    else
      perform public.fm_set_node_done(step, null, current_date);
    end if;
    perform pg_temp.check_legacy_tree(task, 1);
    select array_agg(outcome order by plan_date) into after_undo from public.fm_placements where step_id = step;
    if after_done is distinct from array['done','pending'] or after_undo is distinct from array['pending','pending']
      or not exists (select from public.fm_tasks where id = task and status = 'open' and completed_at is null)
      or not exists (select from public.fm_task_nodes where id = step and done_at is null)
      or (select p from public.fm_placements p where p.id = tomorrow.id) is distinct from tomorrow
      or (select a from public.fm_day_assignments a where a.task_id = task) is distinct from assignment
      then raise exception '% 経由で配置が不一致。完了時 %、取り消し後 %', route, after_done, after_undo; end if;
  end loop;
end $$;

do $$
declare
  task uuid;
  step uuid;
  original uuid;
  phase uuid;
  stamp timestamptz := now() - interval '1 hour';
  plan jsonb := '{
    "kind":"slides", "quantity":2, "estimate_minutes":20, "estimate_source":"table", "goal":"構成", "load":"normal",
    "phases":[{"key":"outline","title":"構成","todo":"順序","minutes":20,"base_minutes":20,
               "load":"normal","position":1,"skipped":false}],
    "steps":[{"phase_key":"outline","title":"一","minutes":10},{"phase_key":"outline","title":"二","minutes":10}]
  }';
  call_id uuid;
  item uuid;
  tasks jsonb;
  steps jsonb;
  grp uuid := gen_random_uuid();
  team_task uuid;
  owner_id uuid := auth.uid();
  peer_id uuid := md5('sync-peer')::uuid;
  invite text;
begin
  insert into public.fm_tasks (title) values ('資料') returning id into task;
  insert into public.fm_task_steps (task_id, title, minutes) values (task, '最初', 10);
  perform pg_temp.check_legacy_tree(task, 1);

  perform public.fm_replace_task_steps(task, '[{"title":"一","minutes":5},{"title":"二","minutes":15}]', '', 'normal');
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_replace_task_plan(task, plan, 0);
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_replace_task_plan(task, jsonb_set(plan, '{phases,0,todo}', '"構成が揃う"'), 0);
  perform pg_temp.check_legacy_tree(task, 2);

  select id into strict original from public.fm_task_steps where task_id = task and title = '一';
  select id into strict step from public.fm_task_steps where task_id = task and title = '二';
  perform public.fm_set_step_done(original, stamp, current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_set_step_done(original, null, current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  perform public.fm_set_step_done(original, stamp, current_date);
  perform public.fm_complete_task(task, '{}');
  perform pg_temp.check_legacy_tree(task, 2);
  if exists (select from public.fm_task_nodes where task_id = task and done_at is null)
    then raise exception '直接完了でゴールが未完了のまま'; end if;
  update public.fm_tasks set status = 'open', completed_at = null where id = task;
  perform pg_temp.check_legacy_tree(task, 2);
  if (select count(*) from public.fm_task_nodes where task_id = task and done_at is not null) <> 1
    or not exists (select from public.fm_task_nodes where id = original and done_at = stamp)
    then raise exception '取り消しが元の進捗を変えた'; end if;

  insert into public.fm_placements (task_id, step_id, plan_date, load, placed_at)
    values (task, step, current_date, 'normal', now());
  perform public.fm_set_node_done(step, now(), current_date);
  perform public.fm_set_node_done(step, now() + interval '1 minute', current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_tasks where id = task and status = 'done' and completed_at is not null)
    or not exists (select from public.fm_placements where step_id = step and outcome = 'done' and done_at = now())
    or not exists (select from public.fm_task_nodes where id = step and done_at = now())
    or not exists (select from public.fm_task_nodes where task_id = task and not is_action and done_at = now())
    then raise exception '行動の完了・再送で親・配置・完了時刻が違う'; end if;
  perform public.fm_set_node_done(step, null, current_date);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_tasks where id = task and status = 'open' and completed_at is null)
    or not exists (select from public.fm_placements where step_id = step and outcome = 'pending' and done_at is null)
    or not exists (select from public.fm_task_nodes where task_id = task and not is_action and done_at is null)
    then raise exception '行動の取り消しで親・配置が戻らない'; end if;

  delete from public.fm_task_phases where task_id = task;
  perform pg_temp.check_legacy_tree(task, 2);

  insert into public.fm_tasks (title) values ('工程の再利用') returning id into task;
  perform public.fm_replace_task_plan(task, plan, 0);
  select id into strict phase from public.fm_task_phases where task_id = task;
  select id into strict step from public.fm_task_steps where task_id = task and title = '一';
  perform public.fm_upsert_focus_session(task, step, 10, stamp, now(), false);
  perform public.fm_replace_task_plan(task, '{
    "kind":"report", "quantity":1, "estimate_minutes":15, "estimate_source":"table", "goal":"下書き", "load":"normal",
    "phases":[{"key":"draft","title":"草稿","todo":"文章","minutes":15,"base_minutes":15,
               "load":"normal","position":1,"skipped":false}],
    "steps":[{"phase_key":"draft","title":"書く","minutes":15}]
  }', 0);
  perform pg_temp.check_legacy_tree(task, 1);
  if not exists (select from public.fm_tasks where id = task and kind = 'report')
    or exists (select from public.fm_task_phases where id = phase)
    or not exists (select from public.fm_task_nodes where id = phase and archived_at is not null)
    or not exists (select from public.fm_task_nodes where id = step and parent_id = phase
        and done_at is null and archived_at is not null)
    then raise exception '種類を変えたときに未完了の実績と工程が退避されない'; end if;
  perform public.fm_replace_task_plan(task, plan, 0);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_task_phases where task_id = task and id <> phase and phase_key = 'outline')
    or (select count(*) from public.fm_task_nodes where id in (phase, step) and archived_at is not null) <> 2
    or not exists (select from public.fm_focus_sessions where node_id = step and step_id is null
      and task_kind = 'slides' and phase_key = 'outline' and goal_ids = array[phase])
    then raise exception '退避した工程の再利用で実績が新しい工程に移った'; end if;

  perform public.fm_replace_task_tree(task, '[
    {"key":"g","title":"木の親","is_action":false,"done_criteria":"揃う"},
    {"key":"a","parent_key":"g","title":"集中","is_action":true},
    {"key":"h","title":"未使用の親","is_action":false,"done_criteria":"揃う"},
    {"key":"b","parent_key":"h","title":"未使用","is_action":true}
  ]');
  select id into strict step from public.fm_task_nodes where title = '集中';
  perform public.fm_upsert_focus_session(task, step, 25, stamp + interval '1 minute', now(), false);
  perform public.fm_replace_task_steps(task, '[{"title":"計画","minutes":20}]', '', 'normal');
  perform pg_temp.check_legacy_tree(task, 1);
  if exists (select from public.fm_task_nodes where title = '未使用の親')
    or (select count(*) from public.fm_task_nodes where title in ('木の親','集中') and archived_at is not null) <> 2
    then raise exception '旧版の入れ替えで空の AI ゴールが残ったか、実績のある枝が消えた'; end if;

  for i in 1..3 loop
    task := gen_random_uuid();
    tasks := jsonb_build_array(jsonb_build_object('id', task, 'title', '候補'));
    steps := jsonb_build_array(jsonb_build_object('task_id', task, 'title', '一歩', 'minutes', 15, 'position', 3));
    if i = 1 then
      perform public.fm_save_capture(gen_random_uuid(), tasks, steps);
    else
      insert into public.fm_calls (kind) values ('manual') returning id into call_id;
      insert into public.fm_call_items (call_id, item_group, title) values (call_id, 'task', '候補') returning id into item;
      tasks := jsonb_set(tasks, '{0,item_id}', to_jsonb(item));
      if i = 2 then
        perform public.fm_apply_call_items(call_id, array[item], tasks, steps, '[]', '[]', '{}', false);
      else
        perform public.fm_apply_call_review(call_id, array[item], tasks, steps, '[]', '[]', '[]', '{}', false);
      end if;
    end if;
    perform pg_temp.check_legacy_tree(task, 1);
  end loop;

  perform public.fm_group_create(grp, '並行テスト');
  insert into public.fm_group_tasks (group_id, scope, title) values (grp, 'team', '共有') returning id into team_task;
  perform public.fm_group_assign_task(grp, team_task, auth.uid());
  task := public.fm_group_plan_task(team_task);
  perform pg_temp.check_legacy_tree(task, 1);
  update public.fm_group_tasks set status = 'done' where id = team_task;
  perform pg_temp.check_legacy_tree(task, 1);
  if not exists (select from public.fm_task_nodes where task_id = task and done_at is not null)
    then raise exception 'チーム側で完了した一歩が同期されていない'; end if;

  select link.token into strict invite from public.fm_group_issue_invite_link(grp) link;
  perform set_config('request.jwt.claim.sub', peer_id::text, true);
  perform public.fm_group_accept_invite(invite);
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform public.fm_group_approve_membership(grp, peer_id);
  insert into public.fm_group_tasks (group_id, scope, title) values (grp, 'team', '共同作業') returning id into team_task;
  perform public.fm_group_assign_task(grp, team_task, owner_id);
  perform public.fm_group_assign_task(grp, team_task, peer_id);
  task := public.fm_group_plan_task(team_task);
  update public.fm_tasks set status = 'open' where id = task;
  perform public.fm_replace_task_plan(task, plan, 0);
  select id into strict original from public.fm_task_steps where task_id = task and title = '一';
  select id into strict step from public.fm_task_steps where task_id = task and title = '二';
  perform public.fm_set_step_done(original, stamp, current_date);

  perform set_config('request.jwt.claim.sub', peer_id::text, true);
  update public.fm_group_tasks set status = 'done' where id = team_task;
  if not found or exists (select from public.fm_task_nodes where task_id = task)
    or exists (select from public.fm_task_steps where task_id = task)
    or exists (select from public.fm_tasks where id = task)
    then raise exception '別の担当者が完了できないか、本人の個人タスクを参照できた'; end if;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_tasks where id = task and status = 'done'
      and completed_at = now() and completed_step_ids = array[step])
    or not exists (select from public.fm_task_nodes where id = step and done_at = now())
    or not exists (select from public.fm_task_nodes where task_id = task and not is_action and done_at = now())
    or not exists (select from public.fm_task_nodes where id = original and done_at = stamp)
    then raise exception '別の担当者による完了で一歩・ゴール・取り消し対象が違う'; end if;
  update public.fm_tasks set status = 'open', completed_at = null where id = task;
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_tasks where id = task and status = 'open'
      and completed_at is null and completed_step_ids is null)
    or not exists (select from public.fm_task_nodes where id = step and done_at is null)
    or not exists (select from public.fm_task_nodes where task_id = task and not is_action and done_at is null)
    or not exists (select from public.fm_task_nodes where id = original and done_at = stamp)
    or not exists (select from public.fm_group_tasks where id = team_task and status = 'done')
    then raise exception '本人の取り消しで元の進捗に戻らないか、チームの完了が変わった'; end if;

  update public.fm_group_tasks set status = 'todo' where id = team_task;
  set constraints fm_require_remaining_action immediate;
  reset role;
  alter table public.fm_task_nodes force row level security;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', peer_id::text, true);
  begin
    update public.fm_group_tasks set status = 'done' where id = team_task;
    raise exception '行動を更新できない権限でチームの完了が通った';
  exception when insufficient_privilege then
    if sqlerrm <> 'cannot sync task step with its action' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform pg_temp.check_legacy_tree(task, 2);
  if not exists (select from public.fm_group_tasks where id = team_task and status = 'todo')
    or not exists (select from public.fm_tasks where id = task and status = 'open'
      and completed_at is null and completed_step_ids is null)
    or not exists (select from public.fm_task_steps where id = step and done_at is null)
    then raise exception '同期できなかったチーム完了が一部だけ残った'; end if;
end $$;
rollback;
select 'task tree sync ok' as result;
