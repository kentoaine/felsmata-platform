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
