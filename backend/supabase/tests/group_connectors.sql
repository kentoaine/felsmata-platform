begin;
select set_config('request.jwt.claim.sub', md5('connector-owner')::uuid::text, true);
do $$
declare
  g uuid := md5('connector-team')::uuid;
  owner_id uuid := md5('connector-owner')::uuid;
  member_id uuid := md5('connector-member')::uuid;
  second_group uuid := md5('connector-team2')::uuid;
  chat text := 'C' || repeat('a',32);
  line_time timestamptz;
  sid uuid := gen_random_uuid();
  p text;
begin
  if exists (select from pg_proc where proname like 'fm_group_slack_%') then raise exception 'old RPC remains'; end if;
  if not exists (select from public.fm_group_connector_target(g,'slack') where token_cipher = 'fixture'
      and workspace_id = 'T1' and channel_id = 'C1' and revision = 2 and not disabled)
      or public.fm_group_connector_state_group('slack', repeat('2',64)) <> g
      or (select result from public.fm_group_connector_send_begin(g,'slack',md5('connector-sent')::uuid,2)) <> 'sent'
      or not exists (select from fm_private.group_connector_revisions where group_id = g and provider = 'slack' and revision = 2)
    then raise exception 'old Slack data lost'; end if;
  set local role authenticated;
  perform public.fm_group_connector_begin(g,'discord',repeat('3',64));
  perform public.fm_group_connector_begin(g,'line',repeat('4',64));
  perform public.fm_group_connector_begin(g,'line',repeat('5',64));
  begin
    perform public.fm_group_connector_state_group('slack',repeat('3',64));
    raise exception 'state not bound to provider';
  exception when insufficient_privilege then null;
  end;
  if public.fm_group_connector_state_group('discord',repeat('3',64)) <> g then raise exception 'wrong guild owner'; end if;
  begin
    perform public.fm_group_connector_line_leave(chat, clock_timestamp());
    raise exception 'leave allowed without signature';
  exception when insufficient_privilege then null;
  end;
  set local role service_role;
  perform public.fm_group_connector_complete('discord',owner_id,repeat('3',64),'123','guild',null,null,null);
  perform public.fm_group_connector_set_channel('discord',owner_id,g,1,'456','text');
  line_time := clock_timestamp();
  if public.fm_group_connector_complete('line',null,repeat('4',64),chat,'old',null,null,line_time) is not null
      or public.fm_group_connector_complete('line',null,repeat('5',64),chat,'early',null,null,line_time - interval '1 hour') is not null
      or public.fm_group_connector_complete('line',null,repeat('5',64),chat,'late',null,null,line_time + interval '1 hour') is not null
      or public.fm_group_connector_complete('line',null,repeat('5',64),chat,'group',null,null,line_time) is distinct from g
      or public.fm_group_connector_complete('line',null,repeat('5',64),chat,'replay',null,null,line_time) is not null
    then raise exception 'LINE code was not single use'; end if;
  if not exists (select from public.fm_group_connector_target(g,'line')
      where channel_id = chat and workspace_id = chat and token_cipher is null and revision = 1)
      or not exists (select from public.fm_group_connector_target(g,'discord')
      where channel_id = '456' and workspace_id = '123' and token_cipher is null and revision = 2)
    then raise exception 'shared bots have incorrect targets or stored tokens'; end if;
  begin
    perform public.fm_group_connector_set_channel('line',owner_id,g,1,chat,'forged');
    raise exception 'manual LINE channel selection allowed';
  exception when sqlstate 'PT409' then null;
  end;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  if exists (select from public.fm_group_connector_connections where group_id = g)
      or exists (select from public.fm_muripo_sends where user_id = owner_id)
    then raise exception 'outsider read connections or sends'; end if;
  begin
    perform public.fm_group_connector_send_begin(g,'line',gen_random_uuid(),1);
    raise exception 'outsider sent message';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',member_id::text,true);
  if (select count(*) from public.fm_group_connector_connections where group_id = g) <> 3
    then raise exception 'one provider overwrote another'; end if;
  foreach p in array array['slack','discord','line'] loop
    begin
      perform public.fm_group_connector_begin(g,p,repeat('6',64));
      raise exception 'member install';
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.fm_group_connector_disconnect(g,p,1);
      raise exception 'member disconnect';
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.fm_group_connector_target(g,p);
      raise exception 'member read credential';
    exception when insufficient_privilege then null;
    end;
  end loop;
  if (select result from public.fm_group_connector_send_begin(g,'discord',sid,2)) <> 'send' then raise exception 'send denied'; end if;
  begin
    perform public.fm_group_connector_send_finish('line',sid,'sent');
    raise exception 'wrong provider finished send';
  exception when insufficient_privilege then null;
  end;
  perform public.fm_group_connector_send_finish('discord',sid,'sent');
  begin
    perform public.fm_group_connector_send_begin(g,'line',sid,1);
    raise exception 'send id reused across providers';
  exception when sqlstate 'PT409' then null;
  end;
  if (select result from public.fm_group_connector_send_begin(g,'line',gen_random_uuid(),2)) <> 'rejected_changed'
    then raise exception 'wrong provider revision'; end if;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.fm_group_create(second_group, '共有');
  perform public.fm_group_connector_begin(second_group,'discord',repeat('6',64));
  perform public.fm_group_connector_begin(second_group,'line',repeat('7',64));
  set local role service_role;
  perform public.fm_group_connector_complete('discord',owner_id,repeat('6',64),'123','guild',null,null,null);
  perform public.fm_group_connector_complete('line',null,repeat('7',64),chat,'group',null,null,clock_timestamp());
  perform public.fm_group_connector_line_leave(chat, line_time - interval '1 second');
  if exists (select from public.fm_group_connector_target(g,'line') where disabled) then raise exception 'old leave replayed'; end if;
  perform public.fm_group_connector_line_leave(chat, clock_timestamp());
  set local role authenticated;
  if (select count(*) from public.fm_group_connector_connections where provider = 'line' and status = 'revoked') <> 2
      or (select disabled from public.fm_group_connector_send_begin(g,'line',gen_random_uuid(),1)) is not true
    then raise exception 'leave did not disable all connections'; end if;
  if public.fm_group_connector_disconnect(g,'discord',2) or not public.fm_group_connector_disconnect(second_group,'discord',1)
    then raise exception 'Discord sharing broken'; end if;
  if public.fm_group_connector_state_group('slack',repeat('2',64)) <> g or not exists
      (select from public.fm_group_connector_connections where group_id = g and provider = 'slack' and revision = 2 and status = 'active')
    then raise exception 'unrelated connection or state changed'; end if;
  perform public.fm_group_connector_begin(g,'line',repeat('8',64));
  perform public.fm_group_connector_begin(g,'discord',repeat('a',64));
  reset role;
  update fm_private.group_connector_states set expires_at = now() where provider in ('line','discord') and group_id = g;
  begin
    perform public.fm_group_connector_state_group('discord',repeat('a',64));
    raise exception 'expired OAuth state resolved';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.fm_group_connector_complete('discord',owner_id,repeat('a',64),'123','expired',null,null,null);
    raise exception 'expired OAuth state accepted';
  exception when insufficient_privilege then null;
  end;
  if public.fm_group_connector_complete('line',null,repeat('8',64),chat,'expired',null,null,clock_timestamp()) is not null
    then raise exception 'expired code accepted'; end if;
  perform public.fm_group_connector_begin(g,'line',repeat('9',64));
  update public.fm_group_groups set status = 'stopped' where id = g;
  begin
    perform public.fm_group_connector_complete('line',null,repeat('9',64),chat,'stopped',null,null,clock_timestamp());
    raise exception 'stopped group installed';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
-- 他のテストから旧データが見えないように、移行の確認に使ったグループだけを片付ける。
delete from public.fm_group_groups where id = md5('connector-team')::uuid;
delete from auth.users where id in (md5('connector-owner')::uuid, md5('connector-member')::uuid);
