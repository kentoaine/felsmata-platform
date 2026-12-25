begin;
insert into auth.users values (md5('voice-progress-owner')::uuid), (md5('voice-progress-other')::uuid);
set local role authenticated;
select set_config('request.jwt.claim.sub', md5('voice-progress-owner')::uuid::text, true);

do $$
declare
  task uuid;
  action uuid;
  session_id uuid;
  candidate uuid;
  revision timestamptz;
  payload jsonb;
begin
  task := public.fm_create_open_task('{"title":"発表の原稿","source":"manual"}');
  select id into strict action from public.fm_task_nodes where task_id = task;
  payload := jsonb_build_object('taskId', task, 'actionProgress', jsonb_build_object(
    'actionId', action, 'actionTitle', '発表の原稿', 'previous', 0, 'percent', 50));

  insert into public.fm_calls(kind) values ('manual') returning id into session_id;
  insert into public.fm_call_items(call_id, item_group, title, detail)
    values (session_id, 'plan', '発表の原稿', payload) returning id into candidate;
  if (select progress_percent from public.fm_task_nodes where id = action) <> 0 then
    raise exception '通話終了だけで途中の記録が変わった'; end if;

  perform set_config('request.jwt.claim.sub', md5('voice-progress-other')::uuid::text, true);
  if public.fm_apply_call_review(session_id, array[candidate], '[]', '[]', '[]', '[]', '[]', '{}', true) is not null
    then raise exception '別人の通話を承認できた'; end if;
  perform set_config('request.jwt.claim.sub', md5('voice-progress-owner')::uuid::text, true);
  perform public.fm_apply_call_review(session_id, '{}', '[]', '[]', '[]', '[]', '[]', '{}', true);
  if (select progress_percent from public.fm_task_nodes where id = action) <> 0 then
    raise exception '見送った途中の記録が適用された'; end if;

  payload := jsonb_set(payload, '{actionProgress,pauseOn}', '"2026-12-08"');
  insert into public.fm_calls(kind) values ('manual') returning id into session_id;
  insert into public.fm_call_items(call_id, item_group, title, detail)
    values (session_id, 'plan', '発表の原稿', payload) returning id into candidate;
  for i in 1..2 loop
    if public.fm_apply_call_review(session_id, array[candidate], '[]', '[]', '[]', '[]', '[]', '{}', true) is distinct from 1
      then raise exception '確認した候補を反映できなかった'; end if;
    if not exists (select 1 from public.fm_task_nodes where id = action and progress_percent = 50
        and done_at is null and origin = 'user')
      then raise exception '本人の途中記録を保存できなかった'; end if;
  end loop;
  if not exists (select 1 from public.fm_tasks where id = task and status = 'open' and planned_at is null and due_at is null)
    then raise exception '途中の記録が時刻や完了まで変えた'; end if;

  payload := jsonb_set(jsonb_set(payload, '{actionProgress,previous}', '50'), '{actionProgress,percent}', '75');
  insert into public.fm_calls(kind) values ('checkin') returning id into session_id;
  insert into public.fm_call_items(call_id, item_group, title, detail)
    values (session_id, 'plan', '発表の原稿', payload) returning id into candidate;
  select updated_at into revision from public.fm_tasks where id = task;
  perform public.fm_edit_task_node(task, action, revision, '{"progress_percent":25}');
  begin
    perform public.fm_apply_call_review(session_id, array[candidate], '[]', '[]', '[]', '[]', '[]', '{}', true);
    raise exception '別端末が変更済みの作業を上書きできた';
  exception when sqlstate 'PT409' then null;
  end;
  if (select progress_percent from public.fm_task_nodes where id = action) <> 25
    or (select accepted from public.fm_call_items where id = candidate) is not null then
    raise exception '競合時の更新が取り消されていない'; end if;
  perform public.fm_apply_call_review(session_id, '{}', '[]', '[]', '[]', '[]', '[]', '{}', true);
end
$$;

rollback;
