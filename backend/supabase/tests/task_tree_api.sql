begin;
insert into auth.users values (md5('tree-api-owner')::uuid), (md5('tree-api-other')::uuid);
create function pg_temp.reject_first_action() returns trigger language plpgsql as $$
begin
  raise sqlstate 'FM001' using message = '最初の節を保存できない';
end $$;
create trigger reject_first_action before insert on public.fm_task_nodes
  for each row when (new.title = '保存失敗の検査') execute function pg_temp.reject_first_action();
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('tree-api-owner')::uuid::text, true);

do $$ begin
  if exists (
    select from (values ('fm_replace_task_tree',4), ('fm_save_task_tree',7),
      ('fm_upsert_focus_session',7), ('fm_finish_focus_session',8)) as rpc(name, argc)
    left join pg_proc f on f.pronamespace = 'public'::regnamespace and f.proname = rpc.name
    group by rpc.name, rpc.argc having count(f.oid) <> 1 or max(f.pronargs) <> rpc.argc
  ) then raise exception '木の保存・集中の記録で RPC 名または引数が一意に決まらない'; end if;
end $$;

do $$
declare
  task uuid;
  inbox uuid;
  closed uuid;
  from_call uuid;
begin
  begin
    perform public.fm_create_open_task('{"title":"保存失敗の検査","source":"manual"}');
    raise exception '最初の節なしで登録できた';
  exception when sqlstate 'FM001' then null; end;
  if exists (select from public.fm_tasks where title = '保存失敗の検査')
    then raise exception '最初の節の保存失敗でタスクが残った'; end if;
  task := public.fm_create_open_task('{"title":"健康診断の予約","source":"manual","kind":"admin","quantity":1,
    "goal":"予約済み","external_id":"test-open","planned_at":"2026-12-17T13:00:00+09:00","due_at":"2026-12-18T13:00:00+09:00"}');
  if not exists (select from public.fm_tasks t join public.fm_task_nodes n on t.id = n.task_id
      join public.fm_task_steps s on n.id = s.id where t.id = task and t.user_id = auth.uid() and t.status = 'open'
      and t.decompose_failed and t.goal = '予約済み' and t.kind = 'admin' and t.quantity = 1 and t.external_id = 'test-open'
      and t.planned_at = '2026-12-17T04:00:00Z' and t.due_at = '2026-12-18T04:00:00Z'
      and n.title = t.title and n.is_action and n.origin = 'ai' and s.minutes = 25)
    then raise exception '最初の行動と予定・量・旧版の一歩が保存されていない'; end if;
  insert into public.fm_tasks (title,status,source) values ('受け入れ前','inbox','watch') returning id into inbox;
  begin
    update public.fm_tasks set status = 'open', title = '保存失敗の検査' where id = inbox;
    raise exception '行動を保存できないのに受け入れられた';
  exception when sqlstate 'FM001' then null; end;
  if not exists (select from public.fm_tasks where id = inbox and title = '受け入れ前' and status = 'inbox')
    or exists (select from public.fm_task_steps where task_id = inbox)
    then raise exception '受け入れに失敗して元の Inbox に戻らなかった'; end if;
  update public.fm_tasks set status = 'open', title = '受け入れた題名' where id = inbox;
  update public.fm_tasks set status = 'open' where id = inbox;
  insert into public.fm_tasks (title,status) values ('再開','done') returning id into closed;
  update public.fm_tasks set status = 'open' where id = closed;
  insert into public.fm_tasks (title,source) values ('通話から追加','call') returning id into from_call;
  set constraints fm_call_task_action immediate;
  set constraints fm_call_task_action deferred;
  if exists (select from public.fm_tasks t where t.id in (inbox,closed,from_call) and
      (select count(*) from public.fm_task_nodes n join public.fm_task_steps s on s.id = n.id
        where n.task_id = t.id and n.title = t.title and n.origin = 'ai'
        and n.is_action and n.done_at is null and s.minutes = 25) <> 1)
    then raise exception '再開したタスク・追加したタスクに最初の行動がないか重複した'; end if;
end $$;

do $$
declare
  task uuid;
  root uuid;
  first_action uuid;
  second_action uuid;
  extra uuid;
  version timestamptz;
  started timestamptz := now() - interval '2 hours';
  finished timestamptz := started + interval '37 minutes';
  session_id uuid;
  tree jsonb := '[
    {"key":"g","title":"構成","is_action":false,"done_criteria":"順序が決まる","phase_key":"outline"},
    {"key":"a","parent_key":"g","title":"見出しを書く","is_action":true},
    {"key":"b","parent_key":"g","title":"順序を確かめる","is_action":true}
  ]';
  replacement jsonb := '[{"key":"a","title":"提出する","is_action":true}]';
begin
  insert into public.fm_tasks (title, decompose_failed) values ('発表資料', true) returning id, updated_at into task, version;
  if public.fm_save_task_tree(task, tree, '{}', version, 'slides', 3, '完成した資料を提出する')
      is distinct from '{"nodes":3,"actions":2}'::jsonb then raise exception '初回の保存に失敗した'; end if;
  if public.fm_save_task_tree(task, replacement, '{}', version, 'report', 4, '別の基準')
      is distinct from '{"conflict":true}'::jsonb then raise exception '同じ版の二重保存を許した'; end if;
  if not exists (select from public.fm_tasks where id = task and not decompose_failed and kind = 'slides'
      and quantity = 3 and goal = '完成した資料を提出する' and estimate_minutes is null and estimate_before_actuals is null)
    then raise exception '競合した要求が親を変更した'; end if;
  select id into strict root from public.fm_task_nodes where task_id = task and not is_action;
  select id into strict first_action from public.fm_task_nodes where task_id = task and is_action and position = 0;
  select id into strict second_action from public.fm_task_nodes where task_id = task and is_action and position = 1;
  select updated_at into version from public.fm_tasks where id = task;
  begin
    perform public.fm_save_task_tree(task, replacement, '{}', version, 'slides', -1, '不正な量');
    raise exception '不正な量を保存できた';
  exception when check_violation then null; end;
  if not exists (select from public.fm_task_nodes where id = second_action) then raise exception '親の失敗時に木だけ残った'; end if;

  if not public.fm_edit_task_node(task, root, version, '{"title":"骨子","done_criteria":"見出しが並ぶ"}')
    then raise exception 'ゴールを編集できない'; end if;
  if public.fm_edit_task_node(task, first_action, version, '{"title":"上書き"}') is distinct from false
    then raise exception '古い版で変更できた'; end if;
  if public.fm_save_task_tree(task, replacement, '{}', version, 'report', 4, '上書き')
      is distinct from '{"conflict":true}'::jsonb
    or not exists (select from public.fm_task_nodes where id = root and title = '骨子' and origin = 'user')
    or not exists (select from public.fm_task_nodes where id = second_action and archived_at is null)
    then raise exception '生成中に編集した木を上書きした'; end if;
  select updated_at into version from public.fm_tasks where id = task;
  if public.fm_edit_task_node(task, null, version, jsonb_build_object('parent_id',first_action,'is_action',true,'title','子'))
    is not null then raise exception '行動に子を作れた'; end if;
  perform public.fm_edit_task_node(task, null, version, jsonb_build_object(
    'parent_id',root,'is_action',true,'title','要点をまとめる','position',0));
  select id into strict extra from public.fm_task_nodes where task_id = task and is_action and origin = 'user';
  if (select array_agg(id order by position) from public.fm_task_steps where task_id = task)
      is distinct from array[extra, first_action, second_action]
    then raise exception '指定した位置に本人の節を挿入できない'; end if;
  select updated_at into version from public.fm_tasks where id = task;
  perform public.fm_edit_task_node(task, first_action, version, jsonb_build_object(
    'title','見出しを並べる','position',0,'done_at',now(),'plan_date',current_date));
  if (select array_agg(id order by position) from public.fm_task_steps where task_id = task)
      is distinct from array[first_action, extra, second_action]
    or not exists (select from public.fm_task_nodes where id = first_action and origin = 'user' and done_at is not null)
    or not exists (select from public.fm_task_nodes where id = second_action and origin = 'ai')
    then raise exception '順番と完了を反映できないか兄弟の作り手が変わった'; end if;

  select id into strict session_id from public.fm_upsert_focus_session(task, second_action, 25, started, null, false, null);
  perform public.fm_upsert_focus_session(task, second_action, 25, started + interval '1 hour', null, false, null);
  if not exists (select from public.fm_task_nodes where id = second_action and started_at = started)
    then raise exception '最初の開始時刻が変わった'; end if;
  begin
    perform public.fm_finish_focus_session(task, second_action, 25, started, finished, true, 120, 'timer_done');
    raise exception 'タイマー終了を行動完了として記録できた';
  exception when check_violation then null; end;
  if not exists (select from public.fm_focus_sessions where id = session_id and ended_at is null and end_reason is null)
    then raise exception '無効な終了で開始の記録を変えた'; end if;
  perform public.fm_finish_focus_session(task, first_action, 25, started + interval '40 minutes', started + interval '46 minutes',
    true, 0, 'action_done');
  if not exists (select from public.fm_focus_sessions where node_id = first_action and completed and end_reason = 'action_done'
      and task_kind = 'slides' and phase_key = 'outline' and goal_ids = array[root])
    then raise exception '本人による完了の種類・工程・終了理由が変わった'; end if;
  select updated_at into version from public.fm_tasks where id = task;
  perform public.fm_save_task_tree(task, replacement, array[first_action], version, 'slides', 3, '別の基準');
  if not exists (select from public.fm_task_nodes where id = second_action and parent_id = root
      and archived_at is null and done_at is null and origin = 'ai')
    or not exists (select from public.fm_task_steps where id = second_action)
    then raise exception '本人のゴールに新しい子がないのに進行中の行動が消えた'; end if;
  select updated_at into version from public.fm_tasks where id = task;
  replacement := jsonb_set(replacement, '{0,parent_id}', to_jsonb(root));
  perform public.fm_save_task_tree(task, replacement, array[first_action], version, 'report', 1000, '異なる基準');
  if (select count(*) from public.fm_task_nodes where id in (root,first_action,extra) and origin = 'user' and archived_at is null) <> 3
     or not exists (select from public.fm_task_nodes where id = second_action and archived_at is not null)
     or not exists (select from public.fm_tasks where id = task and goal = '完成した資料を提出する' and kind = 'report')
     then raise exception '再分解で編集・追加・完了・退避・元の完了基準を保持できない'; end if;
  for i in 1..2 loop
    if (select id from public.fm_finish_focus_session(task, second_action, 25, started, finished, false, 120, 'timer_done'))
      is distinct from session_id then raise exception '退避後に終了を再送できない'; end if;
  end loop;
  perform public.fm_upsert_focus_session(task, second_action, 25, started, null, false, null);
  if not exists (select from public.fm_focus_sessions where id = session_id and task_kind = 'slides' and phase_key = 'outline'
      and goal_ids = array[root] and node_id = second_action and step_id is null and end_reason = 'timer_done' and not completed)
    or not exists (select from public.fm_task_time_actuals(task) where scope = 'action' and node_id = second_action
      and session_count = 1 and actual_seconds = 2100)
    or exists (select from public.fm_task_nodes where id = second_action and done_at is not null)
    then raise exception '終了理由・開始時の種類や工程・25分超の実働・未完了の記録が違う'; end if;
  select updated_at into version from public.fm_tasks where id = task;
  perform public.fm_edit_task_node(task, first_action, version, jsonb_build_object('done_at',null,'plan_date',current_date));
  if not exists (select from public.fm_task_steps where id = first_action and done_at is null and minutes = 25)
    then raise exception '取り消しが旧版に反映されない'; end if;
  perform public.fm_finish_focus_session(task, extra, 25, started + interval '70 minutes', now(), false, 0, 'abandoned');
  select updated_at into version from public.fm_tasks where id = task;
  if public.fm_edit_task_node(task, root, version, '{"archive":true}') is distinct from false
    then raise exception '子ごと消せた'; end if;
  perform public.fm_edit_task_node(task, extra, version, '{"archive":true}');
  if exists (select from public.fm_task_steps where id = extra)
    or not exists (select from public.fm_focus_sessions where node_id = extra and end_reason = 'abandoned')
    then raise exception '削除で履歴が消えたか旧版の一歩が残った'; end if;

  select updated_at into version from public.fm_tasks where id = task;
  perform set_config('request.jwt.claim.sub', md5('tree-api-other')::uuid::text, true);
  if public.fm_edit_task_node(task, first_action, version, '{"title":"侵入"}') is not null
    or public.fm_edit_task_node(task, null, version, '{"title":"侵入","is_action":true}') is not null
    or public.fm_edit_task_node(task, first_action, version, '{"archive":true}') is not null
    or public.fm_save_task_tree(task, replacement, '{}', version, null, null, '') is not null
    or exists (select from public.fm_finish_focus_session(task, first_action, 25, started, finished, false, 0, 'stopped'))
    then raise exception '他人の木や集中記録に書き込めた'; end if;
end $$;

do $$
declare
  task uuid;
  action uuid;
  other uuid;
  version timestamptz;
  finish jsonb := jsonb_build_object('done_at',now(),'plan_date',current_date);
  undo jsonb := jsonb_build_object('done_at',null,'plan_date',current_date);
  tree jsonb := '[{"key":"a","title":"提出","is_action":true}]';
begin
  insert into public.fm_tasks (title, status) values ('進捗の確認', 'inbox') returning id into task;
  insert into public.fm_task_steps (task_id, title) values (task, '準備') returning id into action;
  select updated_at into version from public.fm_tasks where id = task;
  if public.fm_edit_task_node(task, action, version, finish) is distinct from false
    or public.fm_edit_task_node(task, action, version, undo) is distinct from false
    or public.fm_edit_task_node(task, action, version, '{"title":"改名"}') is distinct from false
    or public.fm_edit_task_node(task, action, version, '{"archive":true}') is distinct from false
    or public.fm_edit_task_node(task, null, version, '{"title":"追加","is_action":true}') is distinct from false
    or public.fm_replace_task_tree(task, tree) is distinct from '{"conflict":true}'::jsonb
    then raise exception 'Inbox の節を変更できた'; end if;
  update public.fm_tasks set status = 'open' where id = task returning updated_at into version;
  if public.fm_edit_task_node(task, action, version, '{"archive":true}') is distinct from false
    then raise exception '最後の行動を削除できた'; end if;
  begin
    update public.fm_task_nodes set archived_at = now() where id = action;
    set constraints fm_require_remaining_action immediate;
    raise exception '直接退避で空にできた';
  exception when check_violation then null; end;
  begin
    delete from public.fm_task_steps where id = action;
    set constraints fm_require_remaining_action immediate;
    raise exception '旧表から最後の行動を削除できた';
  exception when check_violation then null; end;
  if public.fm_edit_task_node(task, action, version, finish) is distinct from true
    then raise exception '行動を完了できなかった'; end if;
  if not exists (select from public.fm_task_nodes where id = action and origin = 'ai' and done_at is not null)
    then raise exception '完了だけで本人編集になった'; end if;
  select updated_at into strict version from public.fm_tasks where id = task and status = 'done';
  if public.fm_edit_task_node(task, action, version, undo || '{"position":0}') is distinct from false
    or public.fm_edit_task_node(task, action, version, '{"title":"改名"}') is distinct from false
    or public.fm_edit_task_node(task, action, version, '{"archive":true}') is distinct from false
    or public.fm_edit_task_node(task, null, version, '{"title":"追加","is_action":true}') is distinct from false
    then raise exception '完了済みの木を編集できた'; end if;
  if public.fm_edit_task_node(task, action, version, undo) is distinct from true
    then raise exception '行動の完了を取り消せなかった'; end if;
  if not exists (select from public.fm_task_nodes where id = action and origin = 'ai' and done_at is null)
    then raise exception '完了取り消しだけで本人編集になった'; end if;
  select updated_at into strict version from public.fm_tasks where id = task and status = 'open';
  perform public.fm_edit_task_node(task, action, version, '{"title":"準備","position":0}');
  perform public.fm_replace_task_tree(task, tree);
  set constraints fm_require_remaining_action immediate;
  set constraints fm_require_remaining_action deferred;
  if exists (select from public.fm_task_nodes where id = action)
    then raise exception '取り消した AI の行動を置き換えられない'; end if;
  select id into strict other from public.fm_task_nodes where task_id = task and is_action;
  insert into public.fm_task_steps (task_id, title, done_at) values (task, '完了済み', now());
  select updated_at into version from public.fm_tasks where id = task;
  if public.fm_edit_task_node(task, other, version, '{"archive":true}') is distinct from false
    then raise exception '完了済みだけ残して未完了の行動を削除できた'; end if;
end $$;

select set_config('request.jwt.claim.sub', md5('tree-api-owner')::uuid::text, true);
do $$
declare
  task uuid := public.fm_create_open_task('{"title":"レポート","source":"manual"}');
  summary jsonb := '{"statement":"都市史の論点をまとめる","deliverable":"2000字のレポート","assumptions":["図は任意"]}';
  invalid jsonb;
begin
  if not exists (select from public.fm_tasks where id = task and fm_tasks.brief is null)
    or not exists (select from public.fm_task_nodes where task_id = task and after_ids is null
      and not skippable and needs is null)
    then raise exception '旧入力の既定値が変わった'; end if;
  for invalid in select * from (values
    (summary - 'deliverable'), (summary || '{"statement":" "}'::jsonb), (summary || '{"extra":true}'::jsonb),
    (summary || '{"assumptions":["一","二","三","四"]}'::jsonb), (summary || '{"assumptions":[null]}'::jsonb)
  ) v(item) loop
    begin
      update public.fm_tasks set brief = invalid where id = task;
      raise exception '不正な前提を保存できた';
    exception when check_violation then null; end;
  end loop;
  begin
    update public.fm_task_nodes set needs = array['資料','設問','図','原稿'] where task_id = task;
    raise exception '要る物を4件保存できた';
  exception when check_violation then null; end;
  update public.fm_tasks set brief = summary where id = task;
  update public.fm_task_nodes set after_ids = '{}', skippable = true, needs = array['授業資料'] where task_id = task;
  perform set_config('request.jwt.claim.sub', md5('tree-api-other')::uuid::text, true);
  if exists (select from public.fm_tasks where id = task)
    or exists (select from public.fm_task_nodes where task_id = task)
    then raise exception '別の利用者から前提や要る物を読めた'; end if;
end $$;

select set_config('request.jwt.claim.sub', md5('tree-api-owner')::uuid::text, true);
do $$
declare
  task uuid := public.fm_create_open_task('{"title":"レポート","source":"manual"}');
  other uuid := public.fm_create_open_task('{"title":"発表","source":"manual"}');
  other_action uuid;
  first_action uuid;
  second_action uuid;
  last_action uuid;
  version timestamptz;
  invalid jsonb;
  summary jsonb := '{"statement":"都市史の論点をまとめる","deliverable":"2000字のレポート","assumptions":["図は任意"]}';
  tree jsonb := '[
    {"key":"g","title":"構成","is_action":false,"done_criteria":"構成が決まる"},
    {"key":"a","parent_key":"g","title":"設問を読む","is_action":true,"after":[],"needs":["授業資料"]},
    {"key":"b","title":"図を作る","is_action":true,"after":["a"],"skippable":true,"needs":[]},
    {"key":"c","title":"本文を書く","is_action":true}
  ]';
begin
  select id into strict other_action from public.fm_task_nodes where task_id = other;
  select updated_at into strict version from public.fm_tasks where id = task;
  if public.fm_save_task_tree(task, jsonb_build_object('brief',summary,'nodes',tree),
      '{}', version, 'report', 2000, '提出した') is distinct from '{"nodes":4,"actions":3}'::jsonb
    then raise exception '理解と木を保存できない'; end if;
  select id into strict first_action from public.fm_task_nodes where task_id = task and title = '設問を読む'
    and after_ids = '{}' and needs = array['授業資料'] and not skippable;
  select id into strict second_action from public.fm_task_nodes where task_id = task and title = '図を作る'
    and after_ids = array[first_action] and skippable and needs = '{}';
  select id into strict last_action from public.fm_task_nodes where task_id = task and title = '本文を書く'
    and after_ids is null and not skippable and needs is null;
  if public.fm_save_task_tree(task, jsonb_build_object('brief',summary - 'statement','nodes',tree),
      '{}', version, 'report', 100, '') is distinct from '{"conflict":true}'::jsonb
    then raise exception '競合した要求で理解を書き換えた'; end if;
  select updated_at into strict version from public.fm_tasks where id = task;
  for invalid in select * from (values
    (jsonb_set(tree, '{1,after}', '["a"]')), (jsonb_set(tree, '{1,after}', '["b"]')),
    (jsonb_set(jsonb_set(tree, '{2,after}', '[]'), '{1,after}', '["c"]')),
    (jsonb_set(tree, '{2,after}', '["g"]')), (jsonb_set(tree, '{2,after}', '["missing"]')),
    (jsonb_set(tree, '{2,after}', to_jsonb(array[other_action]))),
    (jsonb_set(tree, '{2,after}', '["a","a"]')), (jsonb_set(tree, '{2,after}', '[null]')),
    (jsonb_set(tree, '{2,skippable}', '"true"')), (jsonb_set(tree, '{2,needs}', '[false]')),
    (jsonb_set(tree, '{0,after}', '[]'))
  ) v(nodes) loop
    begin
      perform public.fm_save_task_tree(task, jsonb_build_object('brief',summary,'nodes',invalid),
        '{}', version, 'report', 2000, '提出した');
      raise exception '循環・範囲外の参照または不正な行動を許した';
    exception when check_violation then null; end;
  end loop;
  begin
    perform public.fm_save_task_tree(task, jsonb_build_object('brief',summary - 'statement','nodes',tree),
      '{}', version, 'report', 100, '');
    raise exception '不正な理解と木を保存できた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_nodes set after_ids = array[other_action] where id = last_action;
    raise exception '他タスクの行動を指定できた';
  exception when check_violation then null; end;
  if not exists (select from public.fm_tasks where id = task and updated_at = version and brief = summary and quantity = 2000)
    or (select count(*) from public.fm_task_nodes where id in (first_action, second_action, last_action)) <> 3
    then raise exception '検査の失敗で元の木か理解が変わった'; end if;

  perform public.fm_edit_task_node(task, second_action, version, '{"title":"地図を作る"}');
  select updated_at into strict version from public.fm_tasks where id = task;
  perform public.fm_save_task_tree(task, jsonb_build_object('brief',summary,'nodes',jsonb_build_array(
    jsonb_build_object('key','d','is_action',true,'title','地図を載せる','after',array[second_action]))),
    '{}', version, 'report', 2000, '提出した');
  if not exists (select from public.fm_task_nodes where id = second_action and after_ids = '{}' and skippable)
    or not exists (select from public.fm_task_nodes where task_id = task and after_ids = array[second_action])
    then raise exception '残した行動への依存を失ったか、置き換えた行動への依存が残った'; end if;
  select updated_at into strict version from public.fm_tasks where id = task;
  perform public.fm_edit_task_node(task, second_action, version, '{"archive":true}');
  if not exists (select from public.fm_task_nodes where task_id = task and archived_at is null and after_ids = '{}')
    then raise exception '取り除いた行動が先行条件に残った'; end if;
  perform public.fm_replace_task_tree(task, jsonb_set(jsonb_set(tree, '{2,after}', '[]'), '{1,after}', '["b"]'));
  if not exists (select from public.fm_task_nodes a join public.fm_task_nodes b on a.after_ids = array[b.id]
      where a.task_id = task and b.task_id = task and a.title = '設問を読む' and b.title = '図を作る'
        and a.archived_at is null and b.archived_at is null)
    then raise exception '循環しない前方参照が保存されなかった'; end if;
  perform set_config('request.jwt.claim.sub', md5('tree-api-other')::uuid::text, true);
  if public.fm_save_task_tree(task, jsonb_build_object('brief',summary,'nodes',tree),
        '{}', null, 'report', 2000, '提出した') is not null
    then raise exception '他人の理解と木を書き換えられた'; end if;
end $$;

set local role anon;
do $$ begin
  if has_function_privilege(current_user, 'public.fm_create_open_task(jsonb)', 'execute')
    or has_function_privilege(current_user, 'public.fm_edit_task_node(uuid,uuid,timestamptz,jsonb)', 'execute')
    or has_function_privilege(current_user, 'public.fm_save_task_tree(uuid,jsonb,uuid[],timestamptz,text,integer,text)', 'execute')
    or has_function_privilege(current_user, 'public.fm_finish_focus_session(uuid,uuid,integer,timestamptz,timestamptz,boolean,integer,text)', 'execute')
    then raise exception 'anon が編集や記録を実行できる'; end if;
end $$;
rollback;
select 'task tree api ok' as result;
