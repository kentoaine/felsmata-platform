begin;
insert into auth.users values (md5('prep-owner')::uuid);
insert into public.fm_mcp_grants(id, user_id, client_id, client_name, redirect_host, scope) values
  (md5('prep-grant')::uuid, md5('prep-owner')::uuid, 'prep', '下準備', 'example.invalid', 'schedule context'),
  (md5('prep-view')::uuid, md5('prep-owner')::uuid, 'view', '閲覧', 'example.invalid', 'schedule');
insert into fm_private.mcp_tokens(token_hash, grant_id, kind, expires_at)
  select md5(k), md5(k)::uuid, 'access', now() + interval '1 hour' from unnest(array['prep-grant','prep-view']) k;

do $$
declare
  token text := md5('prep-grant');
  t uuid;
  n uuid;
  stamp timestamptz;
  r jsonb;
  today date := fm_private.group_plan_day(now());
  placed timestamptz := (today + time '04:00') at time zone 'Asia/Tokyo';
begin
  perform set_config('request.jwt.claim.sub', md5('prep-owner')::uuid::text, true);
  set local role authenticated;
  insert into public.fm_profiles(user_id, ai_consent_version, ai_consent_at) values (auth.uid(), 'ai-v2', now());
  insert into public.fm_tasks(title, due_at) values ('発表', now() + interval '1 hour') returning id into t;
  insert into public.fm_task_nodes(task_id, title, is_action, position, minutes, minutes_source, ai_assist)
    values (t, '出典', true, 0, 30, 'table', 'prep') returning id into n;
  insert into public.fm_placements(task_id, step_id, plan_date, placed_at, load, planned_minutes)
    values (t, n, today, placed, 'light', 5);
  if public.fm_mcp_schedule(token)->'preparations' is distinct from '[]'::jsonb
    then raise exception '依頼していない開始後の作業を渡した'; end if;
  update public.fm_profiles set ai_consent_version = 'ai-v3' where user_id = auth.uid();
  select updated_at into stamp from public.fm_tasks where id = t;
  perform public.fm_answer_day_question('shortage-' || t, repeat('a', 64), jsonb_build_object(
    'task', jsonb_build_object('id', t, 'updated_at', stamp,
      'nodes', jsonb_build_array(jsonb_build_object('id', n, 'prep_requested', true)))));
  r := public.fm_mcp_schedule(token, 1, now());
  if jsonb_array_length(r->'preparations') is distinct from 1
    or (r#>>'{preparations,0,requested}')::boolean is distinct from true
    or r#>>'{preparations,0,action_id}' is distinct from n::text
    or (r#>>'{preparations,0,start}')::timestamptz is distinct from placed
    or public.fm_mcp_schedule(md5('prep-view'))->'preparations' is distinct from '[]'::jsonb
    then raise exception '開始直後の依頼・許可範囲が違う'; end if;

  update public.fm_profiles set ai_consent_version = null, ai_consent_at = null where user_id = auth.uid();
  if public.fm_mcp_schedule(token)->'preparations' is distinct from '[]'::jsonb
    then raise exception '同意を取り消しても依頼が残った'; end if;
  update public.fm_profiles set ai_consent_version = 'ai-v3', ai_consent_at = now() where user_id = auth.uid();
  if public.fm_mcp_attach_preparation(token, t, n, '出典の要点', array['https://example.invalid/reference'])->>'status' is distinct from 'saved'
    or public.fm_mcp_schedule(token)->'preparations' is distinct from '[]'::jsonb
    or not exists (select from public.fm_task_nodes where id = n and done_at is null and minutes = 30)
    then raise exception '下準備を付けても依頼が残るか元の行動まで変わった'; end if;
end
$$;
rollback;
