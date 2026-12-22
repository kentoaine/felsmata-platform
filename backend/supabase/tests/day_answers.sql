begin;
insert into auth.users values (md5('answer-owner')::uuid), (md5('answer-other')::uuid);
insert into public.fm_mcp_grants(user_id, client_id, client_name, redirect_host, scope) values
  (md5('answer-owner')::uuid, 'day', '資料の整理', 'example.invalid', 'schedule context');
insert into public.fm_context_items(id, user_id, kind, statement, basis, source, structured) values
  (md5('preference')::uuid, md5('answer-owner')::uuid, 'preference', '午前を避ける', 'user_said', 'paste',
    '{"contextKind":"time","context":{"startMinute":480,"endMinute":720,"weekdays":null,"stance":"avoid","load":"any"}}');

set local role authenticated;
select set_config('request.jwt.claim.sub', md5('answer-owner')::uuid::text, true);
do $$
declare
  t uuid;
  n uuid;
  q uuid;
  c uuid := md5('preference')::uuid;
  stamp timestamptz;
  effect jsonb;
  first_hash text := repeat('a', 64);
  second_hash text := repeat('b', 64);
  new_due timestamptz := now() + interval '1 day';
begin
  if has_table_privilege('anon', 'public.fm_day_answers', 'select')
    or has_table_privilege('authenticated', 'public.fm_day_answers', 'insert,update,delete')
    or has_function_privilege('anon', 'public.fm_answer_day_question(text,text,jsonb)', 'execute')
    then raise exception '回答の権限が広すぎる'; end if;
  insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at) values (auth.uid(), 'ai-v2', now());
  insert into public.fm_tasks(title, kind, planned_at) values ('発表', 'slides', now() + interval '1 hour') returning id into t;
  insert into public.fm_task_nodes(task_id, title, is_action, position, minutes, minutes_source, ai_assist)
    values (t, '素材', true, 0, 30, 'llm', 'prep') returning id into n;
  insert into public.fm_task_questions(task_id, position, question, options)
    values (t, 0, '量は？', '["5枚","10枚"]') returning id into q;
  select updated_at into stamp from public.fm_tasks where id = t;
  effect := jsonb_build_object('task', jsonb_build_object('id', t, 'updated_at', stamp, 'quantity', 5,
    'nodes', jsonb_build_array(jsonb_build_object('id', n, 'minutes', 10))),
    'question', jsonb_build_object('id', q, 'option', 0));
  if public.fm_answer_day_question('task-'||q, first_hash, effect) <> 'applied' then raise exception '初回の答えが拒否された'; end if;
  if not exists (select from public.fm_task_questions where id = q and answer = '5枚' and closed_at is not null)
    or not exists (select from public.fm_task_nodes where id = n and minutes = 10 and minutes_source = 'table')
    or not exists (select from public.fm_tasks where id = t and quantity = 5)
    then raise exception '量と見積もりの変更を一緒に反映できなかった'; end if;
  select updated_at into stamp from public.fm_tasks where id = t;
  if public.fm_answer_day_question('task-'||q, first_hash, effect) <> 'replayed'
    or public.fm_answer_day_question('task-'||q, second_hash, effect) <> 'conflict'
    or not exists (select from public.fm_tasks where id = t and updated_at = stamp)
    then raise exception '再送または異なる答えで二重に更新した'; end if;
  insert into public.fm_task_questions(task_id, position, question, options)
    values (t, 1, '締切は？', '["今日","明日"]') returning id into q;
  effect := jsonb_build_object('task', jsonb_build_object('id', t, 'updated_at', stamp,
    'due_at', new_due, 'planned_at', null), 'question', jsonb_build_object('id', q, 'answer', '明日17時'));
  perform public.fm_answer_day_question('shortage-'||t, first_hash, effect);
  if not exists (select from public.fm_task_questions where id = q and answer = '明日17時')
    or not exists (select from public.fm_tasks where id = t and due_at = new_due and planned_at is null)
    then raise exception '締切と開始指定の変更が反映されない'; end if;
  begin
    perform public.fm_answer_day_question('task-'||t, first_hash, effect);
    raise exception '古い計画で更新できた';
  exception when sqlstate 'PT409' then null;
  end;
  if exists (select from public.fm_day_answers where question_id = 'task-'||t)
    then raise exception '競合した質問が既答になった'; end if;
  select updated_at into stamp from public.fm_tasks where id = t;
  effect := jsonb_build_object('task', jsonb_build_object('id', t, 'updated_at', stamp,
    'nodes', jsonb_build_array(jsonb_build_object('id', n, 'position', 1, 'prep_requested', true))));
  perform public.fm_answer_day_question('shortage-'||n, first_hash, effect);
  if not exists (select from public.fm_task_nodes where id = n and position = 1 and prep_requested and done_at is null and minutes = 10)
    then raise exception '下準備の依頼は完了にも見積もりの上書きにもしない'; end if;
  effect := jsonb_build_object('context', jsonb_build_object('id', c, 'accept', true));
  perform public.fm_answer_day_question('context-'||c, first_hash, effect);
  perform public.fm_answer_day_question('context-'||c, first_hash, effect);
  if (select count(*) from public.fm_memories where context_kind = 'time') <> 1
    then raise exception '時間帯の確認を1回だけ反映できなかった'; end if;
  perform public.fm_answer_day_question('evening-2026-12-23', first_hash, '{}');
  perform set_config('request.jwt.claim.sub', md5('answer-other')::uuid::text, true);
  if exists (select from public.fm_day_answers) then raise exception '他人の回答が見える'; end if;
  begin
    perform public.fm_answer_day_question('context-'||c, first_hash, effect);
    raise exception '他人の文脈に回答できた';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.fm_answer_day_question('task-'||q, first_hash, jsonb_build_object('task', jsonb_build_object('id',t,'updated_at',stamp)));
    raise exception '他人のタスクに回答できた';
  exception when sqlstate 'PT409' then null;
  end;
  if exists (select from public.fm_day_answers) then raise exception '失敗した回答が残った'; end if;
  if public.fm_answer_day_question('evening-2026-12-23', second_hash, '{}') <> 'applied'
    then raise exception '別人の既答と競合した'; end if;
end $$;
rollback;

create extension if not exists dblink;
insert into auth.users values (md5('answer-race')::uuid);
insert into public.fm_tasks(id, user_id, title) values (md5('target')::uuid, md5('answer-race')::uuid, '締切の確認');
do $$
declare
  connection text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  pids int[];
  target uuid := md5('target')::uuid;
  change jsonb;
  command text;
  result text;
  deadline timestamptz;
begin
  for i in 1..2 loop
    perform dblink_connect('answer'||i, connection);
    pids[i] := (select pid from dblink('answer'||i, 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec('answer'||i, format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', md5('answer-race')::uuid));
  end loop;
  select jsonb_build_object('task', jsonb_build_object('id', id, 'updated_at', updated_at, 'due_at', now() + interval '1 day'))
    into change from public.fm_tasks where id = target;
  command := format('select fm_answer_day_question(%L, %L, %L)', 'shortage-'||target, repeat('f',64), change);
  perform dblink_exec('answer1', 'begin');
  select r into strict result from dblink('answer1', command) as s(r text);
  if result <> 'applied' then raise exception '最初の回答が拒否された'; end if;
  perform dblink_send_query('answer2', command);
  deadline := clock_timestamp() + interval '8 seconds';
  while not pids[1] = any(pg_blocking_pids(pids[2])) loop
    if clock_timestamp() > deadline then raise exception '同時に届いた回答が確定を待たなかった'; end if;
    perform pg_sleep(0.01);
  end loop;
  perform dblink_exec('answer1', 'commit');
  select r into strict result from dblink_get_result('answer2') as s(r text);
  if result <> 'replayed' then raise exception '同じ回答を2回反映した'; end if;
  perform dblink_disconnect('answer1');
  perform dblink_disconnect('answer2');
end $$;
delete from auth.users where id = md5('answer-race')::uuid;
