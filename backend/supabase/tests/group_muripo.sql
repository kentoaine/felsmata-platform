\set ON_ERROR_STOP on
begin;

insert into auth.users select md5(actor)::uuid from unnest(array['writer','peer','pending','outside']) actor;
insert into fm_group_groups (id, name) values (md5('group')::uuid, 'グループ');
insert into fm_group_memberships (group_id, user_id, role, status)
  select md5('group')::uuid, md5(actor)::uuid, case when actor = 'peer' then 'owner' else 'member' end,
    case when actor = 'pending' then 'pending' else 'active' end
  from unnest(array['writer','peer','pending']) actor;
insert into fm_group_meetings (group_id, id, title, start_at, end_at, created_by)
  values (md5('group')::uuid, md5('meeting')::uuid, '資料の確認', now(), now() + interval '1 hour', md5('peer')::uuid);
insert into fm_group_meeting_participants (group_id, meeting_id, user_id)
  values (md5('group')::uuid, md5('meeting')::uuid, md5('peer')::uuid);
insert into fm_private.share_policy_versions (version) values ('axes-v1');
insert into fm_condition_daily (user_id, day, score, level, sleep_score, sleep_band,
                                recovery_score, recovery_band, schedule_score, schedule_band, updated_at)
  select md5('writer')::uuid, fm_private.group_plan_day(now()) + n, 60,
    case n when -7 then 'good' when -1 then 'steady' else 'low' end,
    80, 'high', 10, 'low', 50, 'mid', case when n = -2 then now() + interval '1 hour' else now() end
  from unnest(array[-8,-7,-2,-1,0,1]) n;

set local role authenticated;
do $$
declare
  actor text;
  grp uuid := md5('group')::uuid;
  meeting uuid := md5('meeting')::uuid;
  ctx record;
begin
  if has_function_privilege('anon', 'fm_group_muripo_context(uuid,uuid)', 'execute') then
    raise exception '匿名で判定材料を取得できる';
  end if;
  foreach actor in array array['outside','pending','writer'] loop
    perform set_config('request.jwt.claim.sub', md5(actor)::uuid::text, true);
    if actor = 'writer' then perform set_config('request.jwt.claims', '{"is_anonymous":true}', true); end if;
    begin
      perform from fm_group_muripo_context(grp, meeting);
      raise exception '対象外のセッションに判定材料が見えた';
    exception when insufficient_privilege then null;
    end;
  end loop;
  perform set_config('request.jwt.claims', '{}', true);
  if exists (select from fm_group_muripo_context(grp, md5('other')::uuid)) then
    raise exception '違う会議が見える';
  end if;
  select * into strict ctx from fm_group_muripo_context(grp, meeting);
  if ctx.participant_count <> 1 or ctx.muripo_judge_at is not null
     or ctx.today is distinct from '{"level":"low"}'::jsonb
     or ctx.baseline <> '[{"level":"good"},{"level":"steady"}]'::jsonb then
    raise exception '本人の今日と過去7日、共有していない軸、参加人数が違う';
  end if;
  insert into fm_profiles (user_id, ai_consent_version, ai_consent_at) values (auth.uid(), 'ai-v2', now());
  begin
    update fm_profiles set muripo_judge_version = 'judge';
    raise exception '確認時刻のない判定同意が通った';
  exception when check_violation then null;
  end;
  begin
    update fm_profiles set muripo_generate_version = 'generate', muripo_generate_at = 'infinity';
    raise exception '無効な生成同意の時刻が通った';
  exception when check_violation then null;
  end;
  update fm_profiles set muripo_judge_version = 'judge', muripo_judge_at = now(),
    muripo_generate_version = 'generate', muripo_generate_at = now();
  update fm_profiles set muripo_generate_version = null, muripo_generate_at = null;
  perform fm_group_set_share(grp, 'axes', 'axes-v1');
  select * into strict ctx from fm_group_muripo_context(grp, meeting);
  if ctx.muripo_judge_version is distinct from 'judge' or ctx.muripo_generate_at is not null
      or (select ai_consent_version from fm_profiles) is distinct from 'ai-v2'
      or ctx.today is distinct from '{"level":"low","sleep":"high","schedule":"mid"}'::jsonb
      or ctx.baseline <> '[{"level":"good","sleep":"high","schedule":"mid"},{"level":"steady","sleep":"high","schedule":"mid"}]'::jsonb then
    raise exception '同意の独立性か軸の範囲が違う';
  end if;
  perform set_config('request.jwt.claim.sub', md5('peer')::uuid::text, true);
  select * into strict ctx from fm_group_muripo_context(grp, meeting);
  if ctx.today is not null or ctx.baseline <> '[]'::jsonb or ctx.muripo_judge_at is not null then
    raise exception 'owner に他人の情報が見えた';
  end if;
  update fm_profiles set muripo_judge_at = null, muripo_judge_version = null;
  if found then raise exception '他人の同意を変えられる'; end if;
end $$;
reset role;
delete from fm_private.share_policy_versions where version = 'axes-v1';
set local role authenticated;
do $$
declare grp uuid := md5('group')::uuid; meeting uuid := md5('meeting')::uuid;
begin
  perform set_config('request.jwt.claim.sub', md5('writer')::uuid::text, true);
  if (select today from fm_group_muripo_context(grp, meeting)) is distinct from '{"level":"low"}'::jsonb then
    raise exception '承認取り下げ後に軸が残る';
  end if;
  perform set_config('request.jwt.claim.sub', md5('peer')::uuid::text, true);
  update fm_group_groups set status = 'stopped' where id = grp;
  begin
    perform from fm_group_muripo_context(grp, meeting);
    raise exception '停止中のチームで作れる';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;

begin;
insert into auth.users select md5('send-' || actor)::uuid from unnest(array['writer','peer','other']) actor;
insert into fm_group_groups (id, name) values (md5('send-group')::uuid, '送信');
insert into fm_group_memberships (group_id, user_id, role, status)
  select md5('send-group')::uuid, md5('send-' || actor)::uuid, case when actor = 'peer' then 'owner' else 'member' end, 'active'
  from unnest(array['writer','peer','other']) actor;
insert into fm_group_connector_connections (group_id,provider,workspace_id,workspace_name,bot_user_id,channel_id,channel_name,revision)
  values (md5('send-group')::uuid,'slack','T1','work','U1','C1','sample',3);
set local role authenticated;
do $$
declare
  grp uuid := md5('send-group')::uuid;
  actor uuid := md5('send-writer')::uuid;
  peer uuid := md5('send-peer')::uuid;
  meeting_id_saved uuid; ended uuid; sid uuid; state record; kind text; outcome text;
  draft jsonb := jsonb_build_object('title','確認','start_at',now(),'end_at',now() + interval '1 hour');
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  select id into strict meeting_id_saved from fm_group_save_meeting(grp,null,draft,array[actor,peer]);
  select id into strict ended from fm_group_save_meeting(grp,null,draft ||
    jsonb_build_object('start_at',now() - interval '1 hour','end_at',now()),array[actor]);
  begin
    perform fm_group_connector_send_begin(grp,'slack',gen_random_uuid(),3,ended,'decline');
    raise exception '終了後も送れる';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', md5('send-other')::uuid::text, true);
  begin
    perform fm_group_connector_send_begin(grp,'slack',gen_random_uuid(),3,meeting_id_saved,'decline');
    raise exception '参加者以外が会議の連絡を送れる';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  foreach outcome in array array['failed','unknown','rejected_changed'] loop
    sid := gen_random_uuid();
    perform fm_group_connector_send_begin(grp,'slack',sid,3,meeting_id_saved,'async');
    perform fm_group_connector_send_finish('slack',sid,outcome);
  end loop;
  if exists (select from fm_group_meeting_participants where meeting_id = meeting_id_saved and attendance is not null)
    then raise exception '届いていない会議で出欠が変わった'; end if;
  foreach kind in array array['decline','async','reschedule'] loop
    sid := gen_random_uuid();
    select * into strict state from fm_group_connector_send_begin(grp,'slack',sid,3,meeting_id_saved,kind);
    if state.result <> 'send' or state.meeting->>'title' is distinct from '確認'
      or state.meeting->>'action_id' is null or (state.meeting->>'start_at')::timestamptz is distinct from now()
      or (state.meeting->>'end_at')::timestamptz is distinct from now() + interval '1 hour' then
      raise exception 'チャンネルへの会議の参照が違う';
    end if;
    perform fm_group_connector_send_finish('slack',sid,'sent');
    if (select attendance from fm_group_meeting_participants where user_id = actor and meeting_id = meeting_id_saved)
        is distinct from (case kind when 'async' then 'async' else 'declined' end)
        or exists (select from fm_group_meeting_participants where user_id = peer and attendance is not null) then
      raise exception '本人の意図に沿って出欠が変わらない';
    end if;
    if (select result from fm_group_connector_send_begin(grp,'slack',sid,3,meeting_id_saved,kind)) <> 'sent'
      then raise exception '同じ操作が重複して送信される'; end if;
    begin
      perform fm_group_connector_send_begin(grp,'slack',sid,3,ended,kind);
      raise exception '別の会議の送信結果を流用できた';
    exception when sqlstate 'PT409' then null; end;
  end loop;
  sid := gen_random_uuid();
  perform fm_group_connector_send_begin(grp,'slack',sid,3,meeting_id_saved,'async');
  update fm_group_meeting_participants set attendance = 'attending' where meeting_id = meeting_id_saved;
  perform fm_group_connector_send_finish('slack',sid,'sent');
  if (select attendance from fm_group_meeting_participants where user_id = actor and meeting_id = meeting_id_saved)
    is distinct from 'attending' then raise exception '送信中に訂正した出欠を上書きした'; end if;
  sid := gen_random_uuid();
  perform fm_group_connector_send_begin(grp,'slack',sid,3,meeting_id_saved,'decline');
  perform fm_group_save_meeting(grp,meeting_id_saved,'{"title":"変更後"}');
  perform fm_group_connector_send_finish('slack',sid,'sent');
  if (select attendance from fm_group_meeting_participants where user_id = actor and meeting_id = meeting_id_saved)
    is distinct from 'attending' then raise exception '編集中の会議で出欠を上書きした'; end if;
  perform fm_group_save_meeting(grp,meeting_id_saved,'{}',array[peer]);
  if exists (select from fm_muripo_sends where meeting_id is not null) then raise exception '参加者から外れても会議が紐付いている'; end if;
end $$;
rollback;
