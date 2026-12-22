begin;
insert into auth.users values (md5('call-answer-owner')::uuid), (md5('call-answer-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('call-answer-owner')::uuid::text, true);

do $$
declare
  task uuid;
  prompt uuid;
  question text;
  stamp timestamptz;
  call_id uuid;
  item uuid;
  due timestamptz := now() + interval '2 days';
  answer jsonb;
  review jsonb;
  digest text := repeat('c', 64);
begin
  insert into public.fm_tasks(title) values ('確認用の下書き') returning id, updated_at into task, stamp;
  insert into public.fm_task_questions(task_id, position, question, options)
    values (task, 0, '締切は？', '["明日9時","明後日9時"]') returning id into prompt;
  question := 'task-' || prompt;
  answer := jsonb_build_object('id', question, 'hash', digest, 'effect', jsonb_build_object(
    'task', jsonb_build_object('id', task, 'updated_at', stamp, 'due_at', due),
    'question', jsonb_build_object('id', prompt, 'answer', '明後日9時')));
  review := jsonb_build_object('dayAnswer', answer);
  insert into public.fm_calls(kind, day_question) values ('manual', jsonb_build_object('id', question)) returning id into call_id;
  insert into public.fm_call_items(call_id, item_group, title, detail)
    values (call_id, 'plan', '締切を変える', review) returning id into item;
  if exists (select from public.fm_tasks where id = task and due_at is not null)
    or exists (select from public.fm_day_answers) then raise exception '承認前に反映された'; end if;

  perform set_config('request.jwt.claim.sub', md5('call-answer-other')::uuid::text, true);
  if exists (select from public.fm_calls where day_question is not null)
    or public.fm_apply_call_review(call_id, array[item], '[]', '[]', '[]', '[]', '[]', '{}', true) is not null
    then raise exception '別人が通話の答えを取得・承認できた'; end if;
  perform set_config('request.jwt.claim.sub', md5('call-answer-owner')::uuid::text, true);

  perform public.fm_apply_call_review(call_id, '{}', '[]', '[]', '[]', '[]', '[]', '{}', true);
  if exists (select from public.fm_day_answers) or exists (select from public.fm_tasks where id = task and due_at is not null)
    then raise exception '未承認の答えが反映された'; end if;

  insert into public.fm_calls(kind, day_question) values ('manual', jsonb_build_object('id', question)) returning id into call_id;
  insert into public.fm_call_items(call_id, item_group, title, detail)
    values (call_id, 'plan', '締切を変える', review) returning id into item;
  for i in 1..2 loop
    if public.fm_apply_call_review(call_id, array[item], '[]', '[]', '[]', '[]', '[]', '{}', true) is distinct from 1
      then raise exception '通話での答えを承認できない'; end if;
  end loop;
  if not exists (select from public.fm_tasks where id = task and due_at = due)
    or not exists (select from public.fm_task_questions q where id = prompt and q.answer = '明後日9時' and closed_at is not null)
    or public.fm_answer_day_question(question, digest, answer->'effect') <> 'replayed'
    then raise exception '通話とカードで締切の反映が重複した'; end if;

  insert into public.fm_calls(kind, day_question) values ('manual', jsonb_build_object('id', question)) returning id into call_id;
  insert into public.fm_call_items(call_id, item_group, title, detail)
    values (call_id, 'plan', '別の答え', jsonb_set(review, '{dayAnswer,hash}', to_jsonb(repeat('b', 64)))) returning id into item;
  begin
    perform public.fm_apply_call_review(call_id, array[item], '[]', '[]', '[]', '[]', '[]', '{}', true);
    raise exception 'カードと競合した答えを承認できた';
  exception when sqlstate 'PT409' then null;
  end;
  if not exists (select from public.fm_call_items where id = item and accepted is null)
    then raise exception '競合した答えが承認済みになった'; end if;
  perform public.fm_apply_call_review(call_id, '{}', '[]', '[]', '[]', '[]', '[]', '{}', true);
  if not exists (select from public.fm_call_items where id = item and accepted is false)
    then raise exception '承認しない選択が残らない'; end if;
  begin
    perform public.fm_apply_call_review(call_id, array[item], '[]', '[]', '[]', '[]', '[]', '{}', true);
    raise exception '取り下げた答えが反映された';
  exception when sqlstate 'PT409' then null;
  end;
end
$$;
rollback;
