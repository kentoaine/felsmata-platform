savepoint slack_recovery;
insert into fm_private.group_slack_members(group_id,slack_user_id,user_id)
  values (md5('button-group')::uuid,'UPEER',md5('button-peer')::uuid);
insert into fm_group_connector_connections(group_id,provider,workspace_id,workspace_name,channel_id,channel_name,revision)
  values (md5('button-group')::uuid,'line','C'||repeat('a',32),'work','C'||repeat('a',32),'line',1);

do $$
declare
  grp uuid := md5('button-group')::uuid;
  sender uuid := md5('button-owner')::uuid;
  peer uuid := md5('button-peer')::uuid;
  meeting uuid; ref uuid; sid uuid; scenario text; clicked timestamptz; reply jsonb;
  task uuid := gen_random_uuid(); req uuid := gen_random_uuid();
  failures text[] := '{}';
begin
  foreach scenario in array array['Slack が1秒遅い初回', 'Slack が1秒進んだ再送', '送信中の回収',
      'unknown のボタン', '滞留した sending のボタン', '送信者が訂正した後のボタン'] loop
    set local role authenticated;
    perform set_config('request.jwt.claim.sub',sender::text,true);
    select id into strict meeting from fm_group_save_meeting(grp,null,
      jsonb_build_object('title','確認','start_at',now(),'end_at',now()+interval '1 hour'),array[sender,peer]);
    sid := gen_random_uuid();
    select (s.meeting->>'action_id')::uuid into strict ref
      from fm_group_connector_send_begin(grp,'slack',sid,3,meeting,'decline') s;
    if scenario in ('送信中の回収','滞留した sending のボタン') then
      reset role;
      update fm_muripo_sends set created_at = clock_timestamp() - interval '2 minutes' where send_id = sid;
      set local role authenticated;
    elsif scenario in ('unknown のボタン','送信者が訂正した後のボタン') then
      perform fm_group_connector_send_finish('slack',sid,'unknown');
    else
      perform fm_group_connector_send_finish('slack',sid,'sent');
      perform fm_group_connector_send_finish('slack',sid,'sent');
    end if;
    case scenario
      when 'Slack が1秒遅い初回' then
        clicked := clock_timestamp() - interval '1 second';
        reply := pg_temp.slack_action('UPEER','meeting_ack',ref,acted_at=>clicked);
        if reply is distinct from '{"status":"attending"}'::jsonb then failures := array_append(failures,scenario); end if;
        if pg_temp.slack_action('UPEER','meeting_alternative',ref,acted_at=>clicked+interval '1 microsecond')
            is distinct from '{"status":"async"}'::jsonb then raise exception '1マイクロ秒後の別案が通らない'; end if;
      when 'Slack が1秒進んだ再送' then
        clicked := clock_timestamp() + interval '1 second';
        if pg_temp.slack_action('UPEER','meeting_alternative',ref,acted_at=>clicked) <> '{"status":"async"}'::jsonb
          then raise exception '初回の別案が通らない'; end if;
        perform set_config('request.jwt.claim.sub',peer::text,true);
        update fm_group_meeting_participants set attendance = 'attending' where meeting_id = meeting and user_id = peer;
        if not found then raise exception 'Web で訂正できない'; end if;
        reply := pg_temp.slack_action('UPEER','meeting_alternative',ref,acted_at=>clicked);
        if reply is distinct from '{"status":"unavailable"}'::jsonb or
            (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = peer) is distinct from 'attending'
          then failures := array_append(failures,scenario); end if;
      when '送信中の回収' then
        perform from fm_group_connector_send_begin(grp,'slack',sid,3,meeting,'decline') where result = 'unknown';
        if not found or (select result from fm_muripo_sends where send_id = sid) is distinct from 'unknown'
          then failures := array_append(failures,scenario); end if;
      else
        if scenario = '送信者が訂正した後のボタン' then
          update fm_group_meeting_participants set attendance = 'attending' where meeting_id = meeting and user_id = sender;
        end if;
        perform pg_temp.slack_action('UPEER','meeting_ack',ref,channel=>'C2');
        if exists (select from fm_muripo_sends where send_id = sid and result = 'sent')
          then raise exception '別のチャンネルからの操作で送信が確定した'; end if;
        reply := pg_temp.slack_action('UPEER','meeting_ack',ref);
        if reply is distinct from '{"status":"attending"}'::jsonb
          or (select result from fm_muripo_sends where send_id = sid) is distinct from 'sent'
          or (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = sender)
            is distinct from (case when scenario = '送信者が訂正した後のボタン' then 'attending' else 'declined' end)
          or (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = peer)
            is distinct from 'attending'
          then failures := array_append(failures,scenario); end if;
    end case;
  end loop;

  insert into fm_group_tasks(id,group_id,title,scope) values (task,grp,'資料の確認','team');
  perform fm_group_request_task(grp,task,peer,req);
  set local role service_role;
  perform from fm_group_task_notice(grp,req,sender,'slack');
  if not found then raise exception '最初の通知が出ない'; end if;
  set local role authenticated;
  perform fm_group_resolve_task_request(grp,task,req,'withdrawn');
  req := gen_random_uuid();
  perform fm_group_request_task(grp,task,peer,req);
  set local role service_role;
  if exists (select from fm_group_task_notice(grp,req,sender,'slack'))
    or exists (select from fm_group_task_notice(grp,req,sender,'line'))
    or exists (select from fm_group_task_notice(grp,req,sender,'discord'))
    then failures := array_append(failures,'撤回直後の同じ相手への再通知'); end if;
  reset role;
  update fm_group_task_requests set notice_claimed_at = clock_timestamp() - interval '61 seconds'
    where task_id = task and status = 'withdrawn';
  set local role service_role;
  if not exists (select from fm_group_task_notice(grp,req,sender,'slack'))
    or not exists (select from fm_group_task_notice(grp,req,sender,'line'))
    or not exists (select from fm_group_task_notice(grp,req,sender,'discord'))
    then raise exception '1分経過後の再通知ができない'; end if;
  if cardinality(failures) > 0 then raise exception '失敗 %', failures; end if;
end $$;
rollback to slack_recovery;
