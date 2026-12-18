begin;

create function pg_temp.enable_notice(g uuid, targets jsonb, preview text default null) returns void
language sql as $$
  select public.fm_group_set_notice(g, targets, coalesce(preview, (select preview_id from public.fm_group_notice(g))),
    'notice-v1', 'notice-jev-v1')
$$;

do $$
declare
  g uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  u uuid := gen_random_uuid();
  today date := date '2026-12-19';
  chat text := 'C' || repeat('a',32);
  approved jsonb := '{"slack":2,"line":1}';
  preview text;
  decision record;
  endpoint text;
begin
  insert into auth.users values (owner_id), (u);
  insert into public.fm_profiles (user_id, display_name) values (u, 'サンプル');
  insert into fm_private.share_policy_versions (version, approved_at) values ('notice-test', now());
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform public.fm_group_create(g, 'サンプル');
  insert into public.fm_group_memberships (group_id, user_id, role, status) values (g,u,'member','active');
  perform public.fm_group_connector_begin(g,'slack',repeat('1',64));
  perform public.fm_group_connector_complete('slack',owner_id,repeat('1',64),'T1','作業場','U1','fixture',null);
  perform public.fm_group_connector_set_channel('slack',owner_id,g,1,'C1','連絡');
  perform public.fm_group_connector_begin(g,'line',repeat('2',64));
  perform public.fm_group_connector_complete('line',null,repeat('2',64),chat,'トーク',null,null,clock_timestamp());

  foreach endpoint in array array['fm_group_notice_candidates(date)','fm_group_notice_begin(uuid,uuid,date)',
      'fm_group_notice_send_begin(uuid,uuid,date,text,bigint,text)','fm_group_notice_finish(uuid,uuid,date,text,text)'] loop
    if has_function_privilege('anon', endpoint, 'execute') or has_function_privilege('authenticated', endpoint, 'execute')
        or not has_function_privilege('service_role', endpoint, 'execute') then raise exception 'job permission %', endpoint; end if;
  end loop;
  foreach endpoint in array array['fm_group_notice(uuid)','fm_group_set_notice(uuid,jsonb,text,text,text)'] loop
    if has_function_privilege('anon',endpoint,'execute') or has_function_privilege('service_role',endpoint,'execute')
        or not has_function_privilege('authenticated',endpoint,'execute') then raise exception 'settings permission %', endpoint; end if;
  end loop;
  if has_table_privilege('authenticated','fm_private.group_notice_rules','select,insert,update,delete')
      or has_table_privilege('authenticated','public.fm_group_notice_sends','insert,update,delete')
      or has_table_privilege('anon','public.fm_group_notice_sends','select')
      or has_table_privilege('service_role','public.fm_group_notice_sends','select,insert,update,delete')
      or has_function_privilege('authenticated','fm_private.notice_facts(uuid,uuid,date)','execute')
    then raise exception 'direct access'; end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  if exists (select from public.fm_group_notice(g)) then raise exception 'outsider read settings'; end if;
  begin
    perform pg_temp.enable_notice(g,approved);
    raise exception 'outsider saved settings';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',u::text,true);
  if not exists (select from public.fm_group_notice(g) where status = 'off' and scope = 'hidden'
      and display_name = 'サンプル' and destinations = '[
        {"provider":"line","workspace_name":"トーク","channel_name":"トーク","revision":1},
        {"provider":"slack","workspace_name":"作業場","channel_name":"連絡","revision":2}]'::jsonb)
    then raise exception 'default settings or exposed connector fields'; end if;
  begin
    perform pg_temp.enable_notice(g,approved);
    raise exception 'hidden consent';
  exception when sqlstate 'PT409' then null;
  end;
  perform public.fm_group_set_share(g,'overall','notice-test');
  select preview_id into preview from public.fm_group_notice(g);
  begin
    perform public.fm_group_set_notice(g,approved,preview,'notice-v1',null);
    raise exception 'missing judge consent';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform pg_temp.enable_notice(g,'{"slack":2}');
    raise exception 'incomplete destination list';
  exception when sqlstate 'PT409' then null;
  end;
  perform pg_temp.enable_notice(g,approved);
  if (select status from public.fm_group_notice(g)) is distinct from 'enabled' then raise exception 'failed to enable'; end if;
  reset role;
  insert into public.fm_condition_daily(user_id,day,score,level,sleep_score,schedule_score,recovery_score,
      sleep_band,schedule_band,recovery_band)
    select u,today-i,50,stage,50,50,50,band,'high','mid'
    from (values (0,'low','low'), (1,'steady','mid'), (2,'good','low'), (8,'good','high')) days(i,stage,band);
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'too little history'; end if;
  insert into public.fm_condition_daily(user_id,day,score,level,sleep_score,sleep_band)
    values (u,today-7,50,'low',50,'high');
  if (select facts from fm_private.notice_facts(g,u,today)) is distinct from
      '{"today":{"level":"low"},"baseline":{"level":"steady"}}'::jsonb then raise exception 'overall scope'; end if;
  update public.fm_condition_daily set level = 'steady' where user_id = u and day = today;
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'not low'; end if;
  update public.fm_condition_daily set level = 'low', updated_at = 'infinity' where user_id = u and day = today;
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'invalid timestamp'; end if;
  update public.fm_condition_daily set updated_at = now() where user_id = u and day = today;
  perform public.fm_group_set_share(g,'axes','notice-test');
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'scope expanded'; end if;
  begin
    perform pg_temp.enable_notice(g,approved,preview);
    raise exception 'stale preview';
  exception when sqlstate 'PT409' then null;
  end;
  perform pg_temp.enable_notice(g,approved);
  if (select facts from fm_private.notice_facts(g,u,today)) is distinct from
      '{"today":{"level":"low","sleep":"low"},"baseline":{"level":"steady","sleep":"mid"}}'::jsonb
    then raise exception 'scope or insufficient axis history'; end if;
  update fm_private.group_notice_rules set confirmed_at = now() - interval '181 days' where user_id = u;
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'expired consent'; end if;
  perform pg_temp.enable_notice(g,approved);
  delete from fm_private.share_policy_versions where version = 'notice-test';
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'withdrawn share'; end if;
  insert into fm_private.share_policy_versions(version,approved_at) values ('notice-test',now());
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'share revived'; end if;
  perform public.fm_group_set_share(g,'axes','notice-test');
  perform pg_temp.enable_notice(g,approved);
  perform public.fm_group_hide_all_shares();
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'hidden after enable'; end if;
  perform public.fm_group_set_share(g,'axes','notice-test');
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'notice revived'; end if;
  perform pg_temp.enable_notice(g,approved);
  perform public.fm_group_set_notice(g,null,null,null,null);
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'disabled notice'; end if;
  perform pg_temp.enable_notice(g,approved);
  select preview_id into preview from public.fm_group_notice(g);
  update public.fm_profiles set display_name = '見本' where user_id = u;
  if (select status from public.fm_group_notice(g)) is distinct from 'consent_required'
      or exists (select from public.fm_group_notice_candidates(today)) then raise exception 'display name changed'; end if;
  begin
    perform pg_temp.enable_notice(g,approved,preview);
    raise exception 'old name accepted';
  exception when sqlstate 'PT409' then null;
  end;
  update public.fm_profiles set display_name = 'サンプル' where user_id = u;
  perform pg_temp.enable_notice(g,approved);
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.fm_group_connector_begin(g,'discord',repeat('4',64));
  perform public.fm_group_connector_complete('discord',owner_id,repeat('4',64),'456','サーバー',null,null,null);
  perform public.fm_group_connector_set_channel('discord',owner_id,g,1,'789','お知らせ');
  if exists (select from public.fm_group_notice_candidates(today)) then raise exception 'new destination'; end if;
  perform public.fm_group_connector_disconnect(g,'discord',2);
  perform set_config('request.jwt.claim.sub',u::text,true);
  if (select status from public.fm_group_notice(g)) is distinct from 'destination_changed'
      or exists (select from public.fm_group_notice_candidates(today)) then raise exception 'old destinations revived'; end if;
  perform pg_temp.enable_notice(g,approved);
  perform public.fm_group_connector_set_channel('slack',owner_id,g,2,'C2','変更先');
  if (select status from public.fm_group_notice(g)) is distinct from 'destination_changed'
      or exists (select from public.fm_group_notice_candidates(today)) then raise exception 'channel changed'; end if;
  begin
    perform pg_temp.enable_notice(g,approved);
    raise exception 'stale revision accepted';
  exception when sqlstate 'PT409' then null;
  end;
  approved := '{"slack":3,"line":1}';
  perform pg_temp.enable_notice(g,approved);
  set local role service_role;
  if not exists (select from public.fm_group_notice_candidates(today) where group_id = g and user_id = u)
    then raise exception 'missing candidate'; end if;
  select * into decision from public.fm_group_notice_begin(g,u,today);
  if not found or decision.targets <> approved or exists (select from public.fm_group_notice_begin(g,u,today))
      or exists (select from public.fm_group_notice_candidates(today)) then raise exception 'repeated decision'; end if;
  reset role;
  update public.fm_condition_daily set sleep_band = 'mid' where user_id = u and day = today;
  if exists (select from public.fm_group_notice_send_begin(g,u,today,'slack',3,decision.facts_revision))
    then raise exception 'changed facts'; end if;
  update public.fm_condition_daily set sleep_band = 'low' where user_id = u and day = today;
  set local role service_role;
  if exists (select from public.fm_group_notice_send_begin(g,u,today,'slack',2,decision.facts_revision))
      or not exists (select from public.fm_group_notice_send_begin(g,u,today,'slack',3,decision.facts_revision)
        where display_name = 'サンプル' and channel_id = 'C2' and token_cipher = 'fixture')
      or exists (select from public.fm_group_notice_send_begin(g,u,today,'slack',3,decision.facts_revision))
    then raise exception 'stale or repeated post'; end if;
  perform public.fm_group_notice_finish(g,u,today,'slack','unknown');
  perform public.fm_group_notice_finish(g,u,today,'slack','sent');
  set local role authenticated;
  perform public.fm_group_set_notice(g,null,null,null,null);
  perform pg_temp.enable_notice(g,approved);
  set local role service_role;
  if exists (select from public.fm_group_notice_send_begin(g,u,today,'line',1,decision.facts_revision))
    then raise exception 'reused approval'; end if;
  perform public.fm_group_notice_finish(g,u,today,null,'skipped');
  set local role authenticated;
  if (select count(*) from public.fm_group_notice_sends where result in ('unknown','skipped')) <> 2
    then raise exception 'receipt state or own read'; end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  if exists (select from public.fm_group_notice_sends) or (select status from public.fm_group_notice(g)) <> 'off'
    then raise exception 'owner read another member'; end if;
  perform public.fm_group_connector_disconnect(g,'line',1);
  perform public.fm_group_connector_begin(g,'line',repeat('3',64));
  reset role;
  perform public.fm_group_connector_complete('line',null,repeat('3',64),chat,'トーク',null,null,clock_timestamp());
  perform set_config('request.jwt.claim.sub',u::text,true);
  if (select status from public.fm_group_notice(g)) <> 'destination_changed' then raise exception 'reconnected'; end if;
  perform pg_temp.enable_notice(g,'{"slack":3,"line":3}');
  perform public.fm_group_connector_disable(g,'line',3);
  if (select status from public.fm_group_notice(g)) <> 'destination_changed' then raise exception 'revoked'; end if;
  perform pg_temp.enable_notice(g,'{"slack":3}');
  if exists (select from public.fm_group_notice_begin(g,u,today)) then raise exception 'new provider set retried'; end if;
  update public.fm_group_memberships set status = 'removed' where group_id = g and user_id = u;
  if exists (select from public.fm_group_notice(g)) or exists (select from fm_private.group_notice_rules where group_id = g)
    then raise exception 'removed member'; end if;
  update public.fm_group_memberships set status = 'active' where group_id = g and user_id = u;
  perform public.fm_group_set_share(g,'overall','notice-test');
  perform pg_temp.enable_notice(g,'{"slack":3}');
  update public.fm_group_groups set status = 'stopped' where id = g;
  if exists (select from public.fm_group_notice(g)) or exists (select from fm_private.group_notice_rules where group_id = g)
    then raise exception 'stopped group'; end if;
end $$;
rollback;
