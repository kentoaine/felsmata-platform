begin;
insert into auth.users values (md5('progress-owner')::uuid), (md5('progress-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('progress-owner')::uuid::text, true);

do $$
declare
  task uuid;
  action uuid;
  parent uuid;
  version timestamptz;
  previous timestamptz;
  bad jsonb;
  amount integer;
begin
  task := public.fm_create_open_task('{"title":"構成を考える","source":"manual"}');
  select id into strict action from public.fm_task_nodes where task_id = task;
  insert into public.fm_task_nodes(task_id, title, is_action, done_criteria, position)
    values (task,'結論',false,'結論がまとまる',1) returning id into parent;
  insert into public.fm_task_nodes(task_id, title, is_action, position) values (task,'手直し',true,2);
  select updated_at into strict version from public.fm_tasks where id = task;
  if exists (select from public.fm_task_nodes where task_id = task and progress_percent <> 0)
    then raise exception '新規の行動に途中の進捗がある'; end if;
  if public.fm_edit_task_node(task,parent,version,'{"progress_percent":25}') is not null
    then raise exception 'ゴールの進捗を直接変更できた'; end if;
  foreach bad in array array['{"progress_percent":null}'::jsonb,'{"progress_percent":-25}',
    '{"progress_percent":100}', '{"progress_percent":12.5}', '{"progress_percent":"50"}',
    '{"progress_percent":[50]}', '{"progress_percent":75,"done_at":null}']
  loop
    if public.fm_edit_task_node(task,action,version,bad) is distinct from false
      then raise exception '無効な途中の記録を受理した'; end if;
  end loop;
  foreach amount in array array[25,50,50,0,75] loop
    if public.fm_edit_task_node(task,action,version,jsonb_build_object('progress_percent',amount)) is not true
      then raise exception '本人の途中の記録に失敗した'; end if;
    if not exists (select from public.fm_task_nodes where id = action and progress_percent = amount
        and done_at is null and origin = 'user') or not exists (
        select from public.fm_task_steps where id = action and done_at is null)
      then raise exception '未完了の状態または本人の進捗が失われた'; end if;
    previous := version;
    select updated_at into strict version from public.fm_tasks where id = task and status = 'open';
    if version = previous or public.fm_edit_task_node(task,action,previous,'{"progress_percent":0}') is distinct from false
      then raise exception '古い計画の進捗で上書きできた'; end if;
  end loop;
  perform set_config('request.jwt.claim.sub', md5('progress-other')::uuid::text, true);
  if public.fm_edit_task_node(task,action,version,'{"progress_percent":25}') is not null
    or exists (select from public.fm_task_nodes where task_id = task)
    then raise exception '別人の進捗を操作できた'; end if;
  perform set_config('request.jwt.claim.sub', md5('progress-owner')::uuid::text, true);
  if public.fm_edit_task_node(task,action,version,jsonb_build_object('done_at',now(),'plan_date',current_date)) is not true
    then raise exception '通常の完了を保存できない'; end if;
  select updated_at into strict version from public.fm_tasks where id = task;
  if public.fm_edit_task_node(task,action,version,'{"progress_percent":25}') is not null
    then raise exception '完了した行動の進捗を変更できた'; end if;
  if public.fm_edit_task_node(task,action,version,jsonb_build_object('done_at',null,'plan_date',current_date)) is not true
    or not exists (select from public.fm_task_nodes where id = action and progress_percent = 75)
    then raise exception '完了を取り消すと途中の記録が失われた'; end if;
end $$;
rollback;
