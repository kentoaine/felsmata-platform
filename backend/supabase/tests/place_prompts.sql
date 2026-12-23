\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-0000000005c3'), ('00000000-0000-0000-0000-0000000005d4');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000005d4', false);
insert into public.fm_tasks (title) values ('B の架空タスク');
select set_config('test.other_task_id', (select id::text from public.fm_tasks where title = 'B の架空タスク'), false);

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000005c3', false);
insert into public.fm_tasks (title) values ('C の架空タスク');
do $$
declare
  own_task uuid := (select id from public.fm_tasks where title = 'C の架空タスク');
  prompt uuid;
begin
  insert into public.fm_place_prompts (plan_date, trigger, place_kind, place_name, task_id, reason)
    values ('2026-12-21', 'arrived', 'other', '図書館', own_task, 'place_suits_memory') returning id into prompt;
  perform set_config('test.prompt_id', prompt::text, false);
  if exists (select 1 from public.fm_place_prompts where id = prompt and place_name is not null)
    then raise exception '提案に場所の名前が残った'; end if;

  begin
    insert into public.fm_place_prompts (plan_date, trigger, place_kind, task_id, reason)
      values ('2026-12-21', 'arrived', 'home', current_setting('test.other_task_id')::uuid, 'open_task');
    raise exception '別の人のタスクで提案を記録できた';
  exception when insufficient_privilege then null;
  end;
  insert into public.fm_place_prompts (plan_date, trigger, place_kind, place_name, task_id, reason)
    values ('2026-12-21', 'arrived', 'other', '35.68,139.76', own_task, 'open_task');
  if exists (select from public.fm_place_prompts where place_name is not null)
    then raise exception '提案に座標を保存した'; end if;
  begin
    update public.fm_place_prompts set reason = 'deadline' where id = prompt;
    raise exception '応答以外の列を書き換えられた';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.fm_place_prompts set response = 'declined' where id = prompt;
    raise exception '応答の時刻なしで応答を保存できた';
  exception when check_violation then null;
  end;
  update public.fm_place_prompts set response = 'declined', responded_at = now() where id = prompt;
  if not exists (select 1 from public.fm_place_prompts where id = prompt and response = 'declined')
    then raise exception '応答を保存できなかった'; end if;
end
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000005d4', false);
do $$
begin
  if exists (select 1 from public.fm_place_prompts) then raise exception '別の人の提案が見える'; end if;
  update public.fm_place_prompts set response = 'accepted', responded_at = now()
    where id = current_setting('test.prompt_id')::uuid;
  if found then raise exception '別の人の提案に応答できた'; end if;
end
$$;
reset role;
