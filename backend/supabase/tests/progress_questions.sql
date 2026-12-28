begin;
insert into auth.users values (md5('progress-owner')::uuid), (md5('progress-other')::uuid);

do $$
declare
  today date := fm_private.group_plan_day(now());
  t uuid;
  a uuid;
  b uuid;
  stamp timestamptz;
  first_id text;
  next_id text;
  question jsonb;
  other jsonb;
  digest text := repeat('a', 64);
begin
  if has_table_privilege('anon', 'public.fm_progress_questions', 'select,insert,update')
    or has_table_privilege('authenticated', 'public.fm_progress_questions', 'update,delete')
    or has_column_privilege('authenticated', 'public.fm_progress_questions', 'answer', 'insert')
    or has_function_privilege('anon', 'public.fm_record_day_decision(date,timestamptz,jsonb,jsonb,jsonb,jsonb)', 'execute')
    or has_function_privilege('anon', 'public.fm_answer_day_question(text,text,text,date)', 'execute')
    then raise exception '進捗を聞く権限が広すぎる'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', md5('progress-owner')::uuid::text, true);
  insert into public.fm_tasks(title) values ('発表') returning id into t;
  insert into public.fm_task_nodes(task_id,title,is_action,position) values (t,'図表',true,0) returning id into a;
  insert into public.fm_task_nodes(task_id,title,is_action,position) values (t,'見直し',true,1) returning id into b;
  select updated_at into stamp from public.fm_tasks where id = t;
  first_id := 'progress-' || a || '-' || today;
  next_id := 'progress-' || b || '-' || today;
  question := jsonb_build_object('topic','progress','task_id',t,'task_updated_at',stamp,
    'action_id',a,'id',first_id,'criterion','a','asked_state','unknown');
  other := question || jsonb_build_object('action_id',b,'id',next_id,'criterion','b');
  perform set_config('request.jwt.claim.sub', md5('progress-other')::uuid::text, true);
  if public.fm_record_day_decision(today,now(),'[]',null,'[]',question)
    then raise exception 'ほかの人の行動を質問にした'; end if;
  perform set_config('request.jwt.claim.sub', md5('progress-owner')::uuid::text, true);
  if not public.fm_record_day_decision(today,now(),'[]',null,'[]',question)
    or public.fm_record_day_decision(today,now(),'[]',null,'[]',other)
    or public.fm_record_day_decision(today,now(),'[]',null,'[]',question)
    then raise exception '計画日あたり1件の上限を守れない'; end if;
  if not exists (select from public.fm_progress_questions where criterion = 'a' and answer is null)
    or exists (select from public.fm_task_nodes where done_at is not null)
    then raise exception '無回答を完了にした'; end if;
  perform set_config('request.jwt.claim.sub', md5('progress-other')::uuid::text, true);
  if exists (select from public.fm_progress_questions)
    or public.fm_answer_day_question(first_id,digest,'done',today) <> 'conflict'
    then raise exception 'ほかの人が進捗を読めたか更新した'; end if;
  perform set_config('request.jwt.claim.sub', md5('progress-owner')::uuid::text, true);
  if public.fm_answer_day_question(first_id,digest,'not_yet',today) <> 'applied'
    or public.fm_answer_day_question(first_id,digest,'not_yet',today) <> 'replayed'
    or public.fm_answer_day_question(first_id,digest,'done',today) <> 'conflict'
    or exists (select from public.fm_task_nodes where done_at is not null)
    then raise exception '「まだ」または再送で残りが変わった'; end if;

  reset role;
  update public.fm_progress_questions set plan_date = today - 1, question_id = 'progress-' || a || '-' || (today - 1)
    where task_id = t;
  set local role authenticated;
  if public.fm_record_day_decision(today,now(),'[]',null,'[]',question)
    then raise exception '同じ状態のまま翌日も聞いた'; end if;
  if not public.fm_record_day_decision(today,now(),'[]',null,'[]',other)
    or public.fm_answer_day_question(next_id,digest,'breakdown',today) <> 'applied'
    or exists (select from public.fm_task_nodes where done_at is not null)
    then raise exception '分け直しの提案で完了した'; end if;
  reset role;
  update public.fm_progress_questions set plan_date = today - 2, question_id = 'progress-' || b || '-' || (today - 2)
    where action_id = b;
  set local role authenticated;
  question := question || jsonb_build_object('asked_state','in_progress');
  if not public.fm_record_day_decision(today,now(),'[]',null,'[]',question)
    or public.fm_answer_day_question(first_id,digest,'done',today) <> 'applied'
    or public.fm_answer_day_question(first_id,digest,'done',today) <> 'replayed'
    then raise exception '状態が変わった行動に答えられない'; end if;
  if not exists (select from public.fm_task_nodes where id = a and done_at is not null)
    or not exists (select from public.fm_task_nodes where id = b and done_at is null)
    or not exists (select from public.fm_tasks where id = t and status = 'open')
    or not exists (select from public.fm_progress_questions where action_id = a and answer = 'done' and answered_at is not null)
    then raise exception '一つの「できた」と行動の完了が一致しない'; end if;
  update public.fm_tasks set due_at = now() + interval '1 day' where id = t returning updated_at into stamp;
  question := jsonb_build_object('id','shortage-' || t || '-1-' || today || '-2','topic','shortage',
    'task_id',t,'task_updated_at',stamp);
  if not public.fm_record_day_decision(today,now(),'[]',null,jsonb_build_array(jsonb_build_object(
      'task_id',t,'task_updated_at',stamp,'remaining_actions',1,'remaining_minutes',20,'today_minutes',10,
      'shortage_minutes',10,'outlook','short','estimated',false)),question)
    then raise exception '提示した期限の相談を保存できない'; end if;
  if not exists (select from public.fm_day_outlooks where task_id = t and offered_question = question->>'id')
    then raise exception '保存後に提示した質問と照合できない'; end if;
end $$;
rollback;

create extension if not exists dblink;
insert into auth.users values (md5('progress-race')::uuid);
insert into public.fm_tasks(id,user_id,title) values
  (md5('progress-t1')::uuid,md5('progress-race')::uuid,'作業一'),
  (md5('progress-t2')::uuid,md5('progress-race')::uuid,'作業二');
insert into public.fm_task_nodes(id,task_id,user_id,title,is_action,position) values
  (md5('progress-a1')::uuid,md5('progress-t1')::uuid,md5('progress-race')::uuid,'一歩目',true,0),
  (md5('progress-a2')::uuid,md5('progress-t2')::uuid,md5('progress-race')::uuid,'別の一歩',true,0);
do $$
declare
  connection text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  today date := fm_private.group_plan_day(now());
  commands text[];
  offered boolean;
  q jsonb;
  result text;
begin
  for i in 1..2 loop
    perform dblink_connect('progress'||i, connection);
    perform dblink_exec('progress'||i, format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', md5('progress-race')::uuid));
    select jsonb_build_object('topic','progress','task_id',t.id,'task_updated_at',t.updated_at,
      'action_id',n.id,'id','progress-' || n.id || '-' || today,'criterion','b','asked_state','unknown') into strict q
      from public.fm_tasks t join public.fm_task_nodes n on n.task_id = t.id where t.id = md5('progress-t'||i)::uuid;
    commands[i] := format('select public.fm_record_day_decision(%L,now(),''[]'',null,''[]'',%L)',today,q);
  end loop;
  perform dblink_exec('progress1','begin');
  select r into strict offered from dblink('progress1', commands[1]) as s(r boolean);
  if not offered then raise exception '最初の質問が記録されなかった'; end if;
  perform dblink_send_query('progress2', commands[2]);
  perform dblink_exec('progress1','commit');
  select r into strict offered from dblink_get_result('progress2') as s(r boolean);
  if offered then raise exception '別端末に2件目を提示した'; end if;
  perform dblink_disconnect('progress1');
  perform dblink_disconnect('progress2');
  update public.fm_task_nodes set title = '変更後の一歩' where id = md5('progress-a1')::uuid;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',md5('progress-race')::uuid::text,true);
  select public.fm_answer_day_question(question_id,repeat('1',64),'done',today) into strict result
    from public.fm_progress_questions;
  if result <> 'conflict' then raise exception '変更前の質問で別の一歩を完了した'; end if;
end $$;
delete from auth.users where id = md5('progress-race')::uuid;
