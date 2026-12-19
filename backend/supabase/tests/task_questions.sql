\set ON_ERROR_STOP on
begin;
insert into auth.users values ('00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000f2');
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';

do $$
declare
  task uuid;
  other_task uuid;
  call uuid;
  first uuid;
  second uuid;
begin
  insert into public.fm_tasks(title, kind) values ('架空の発表', 'slides') returning id into task;
  insert into public.fm_tasks(title) values ('架空の報告') returning id into other_task;
  insert into public.fm_calls(kind) values ('morning') returning id into call;
  insert into public.fm_task_questions(task_id, position, question, options)
    values (task, 0, 'スライドは何枚くらい？', '["5枚まで","10枚前後","20枚以上"]') returning id into first;
  insert into public.fm_task_questions(task_id, position, question, options)
    values (task, 1, 'どこから始める？', '["構成から","資料集めから"]') returning id into second;

  begin
    insert into public.fm_task_questions(task_id, position, question, options) values (task, 1, '重複', '["a","b"]');
    raise exception '同じ位置の質問を保存できた';
  exception when unique_violation then null; end;
  begin
    insert into public.fm_task_questions(task_id, position, question, options) values (other_task, 2, '3件目', '["a","b"]');
    raise exception '3件目の質問を保存できた';
  exception when check_violation then null; end;
  begin
    insert into public.fm_task_questions(task_id, position, question, options) values (other_task, 0, '選択肢が1つ', '["a"]');
    raise exception '選択肢が1つの質問を保存できた';
  exception when check_violation then null; end;
  begin
    insert into public.fm_task_questions(task_id, position, question, options)
      values (other_task, 0, '選択肢が5つ', '["a","b","c","d","e"]');
    raise exception '選択肢が5つの質問を保存できた';
  exception when check_violation then null; end;
  begin
    insert into public.fm_task_questions(task_id, position, question, options) values (other_task, 0, '文字列でない', '["a",1]');
    raise exception '文字列でない選択肢を保存できた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_questions set answer = '10枚前後' where id = first;
    raise exception '閉じた時刻なしで答えを保存できた';
  exception when check_violation then null; end;
  begin
    update public.fm_task_questions set answer = repeat('あ', 41), closed_at = now() where id = first;
    raise exception '41文字の答えを保存できた';
  exception when check_violation then null; end;

  update public.fm_task_questions set asked_call_id = call where id = first and closed_at is null and asked_call_id is null;
  if not found then raise exception '通話で聞いた印を付けられない'; end if;
  update public.fm_task_questions set answer = '10枚前後', closed_at = now() where id = first and closed_at is null;
  if not found then raise exception '答えを保存できない'; end if;
  update public.fm_task_questions set answer = '5枚まで', closed_at = now() where id = first and closed_at is null;
  if found then raise exception '閉じた質問に答え直せた'; end if;
  update public.fm_task_questions set closed_at = now() where id = second and closed_at is null;
  if (select count(*) from public.fm_task_questions where task_id = task and closed_at is null) <> 0
    or (select count(*) from public.fm_task_questions q join public.fm_tasks t on t.id = q.task_id
          where t.kind = 'slides' and q.answer is not null) <> 1
    then raise exception '未回答の絞り込み、または同じ種類の答えの取得が違う'; end if;

  delete from public.fm_calls where id = call;
  if (select asked_call_id from public.fm_task_questions where id = first) is not null
    then raise exception '通話を消しても聞いた印が残った'; end if;
  perform set_config('test.question_task', task::text, true);
  perform set_config('test.question_id', first::text, true);
end
$$;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f2';
do $$
declare
  other_task uuid := current_setting('test.question_task')::uuid;
  other_question uuid := current_setting('test.question_id')::uuid;
  own_task uuid;
begin
  if exists (select 1 from public.fm_task_questions) then raise exception '他人の質問を読めた'; end if;
  update public.fm_task_questions set answer = '書き換え', closed_at = now() where id = other_question;
  if found then raise exception '他人の質問に答えられた'; end if;
  delete from public.fm_task_questions where id = other_question;
  if found then raise exception '他人の質問を消せた'; end if;
  begin
    insert into public.fm_task_questions(task_id, position, question, options) values (other_task, 0, '他人のタスク', '["a","b"]');
    raise exception '他人のタスクに質問を保存できた';
  exception when insufficient_privilege then null; end;
  insert into public.fm_tasks(title) values ('別の利用者のタスク') returning id into own_task;
  begin
    insert into public.fm_task_questions(user_id, task_id, position, question, options)
      values ('00000000-0000-0000-0000-0000000000f1', own_task, 0, '他人の名義', '["a","b"]');
    raise exception '他人の名義で質問を保存できた';
  exception when insufficient_privilege then null; end;
  insert into public.fm_task_questions(task_id, position, question, options) values (own_task, 0, '自分の質問', '["a","b"]');
end
$$;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000f1';
do $$
begin
  if (select count(*) from public.fm_task_questions) <> 2 then raise exception '他人の質問が混ざった'; end if;
  delete from public.fm_tasks where id = current_setting('test.question_task')::uuid;
  if exists (select 1 from public.fm_task_questions) then raise exception 'タスクを消しても質問が残った'; end if;
end
$$;
set local role anon;
do $$
begin
  perform 1 from public.fm_task_questions;
  raise exception 'anon が質問を読めた';
exception when insufficient_privilege then null;
end
$$;
rollback;
select 'task questions ok' as result;
