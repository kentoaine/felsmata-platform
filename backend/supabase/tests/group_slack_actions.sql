\set ON_ERROR_STOP on
begin;

insert into auth.users select md5('button-' || actor)::uuid from unnest(array['owner','peer','other','outside']) actor;
insert into fm_group_groups(id,name) values (md5('button-group')::uuid,'送信先'), (md5('button-other-group')::uuid,'別の組');
insert into fm_group_memberships(group_id,user_id,role,status)
  select md5('button-group')::uuid, md5('button-' || actor)::uuid, case when actor='owner' then 'owner' else 'member' end, 'active'
  from unnest(array['owner','peer','other']) actor;
insert into fm_group_memberships(group_id,user_id,role,status)
  values (md5('button-other-group')::uuid, md5('button-peer')::uuid, 'owner', 'active');
insert into fm_group_connector_connections (group_id,provider,workspace_id,workspace_name,bot_user_id,channel_id,channel_name,revision)
  values (md5('button-group')::uuid,'slack','T1','work','U1','C1','sample',3),
         (md5('button-group')::uuid,'discord','123','work',null,'789','channel',1),
         (md5('button-other-group')::uuid,'slack','T2','work','U2','C2','second',2);

create function pg_temp.slack_action(who text, action text, ref uuid default null, code text default 'a',
  workspace text default 'T1', channel text default 'C1', acted_at timestamptz default clock_timestamp())
returns jsonb language plpgsql as $$
declare caller text := current_user; reply jsonb;
begin
  set local role service_role;
  reply := public.fm_group_connector_slack_action(workspace,channel,who,action,ref,acted_at,repeat(code,64));
  execute format('set local role %I',caller);
  return reply;
end $$;

\ir group_slack_recovery.sql

do $$
declare
  grp uuid := md5('button-group')::uuid;
  other_group uuid := md5('button-other-group')::uuid;
  owner_id uuid := md5('button-owner')::uuid;
  peer uuid := md5('button-peer')::uuid;
  other_member uuid := md5('button-other')::uuid;
  meeting uuid; ref uuid; sid uuid := gen_random_uuid(); clicked_at timestamptz;
  task uuid; req uuid; target record; action text;
  unavailable jsonb := '{"status":"unavailable"}';
  connect jsonb := jsonb_build_object('status','link','group_id',grp);
  connected jsonb := jsonb_build_object('status','connected','group_id',grp);
begin
  foreach action in array array['anon','authenticated'] loop
    if has_table_privilege(action,'fm_private.group_slack_members','select,insert,update,delete')
      or has_function_privilege(action,'public.fm_group_connector_slack_action(text,text,text,text,uuid,timestamptz,text)','execute')
      or has_function_privilege(action,'public.fm_group_connector_slack_uninstall(text,timestamptz)','execute')
      or has_function_privilege(action,'public.fm_group_task_notice(uuid,uuid,uuid,text)','execute')
      or has_function_privilege(action,'fm_private.resolve_task_request(uuid,uuid,uuid,text,uuid,uuid)','execute')
    then raise exception '一般のセッションに Slack 操作または他人の対応表への権限がある'; end if;
  end loop;
  if has_function_privilege('anon','public.fm_group_connector_slack_link(uuid,text)','execute') or
      has_column_privilege('authenticated','fm_group_task_requests','notice_id','select') then
    raise exception '未認証での連携、またはチームへの操作 ID の公開';
  end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  select id into strict meeting from fm_group_save_meeting(grp,null,
    jsonb_build_object('title','共有','start_at',now(),'end_at',now()+interval '1 hour'),array[owner_id,peer]);
  select (meeting_ref.meeting->>'action_id')::uuid into strict ref
    from fm_group_connector_send_begin(grp,'slack',sid,3,meeting,'decline') meeting_ref;
  if pg_temp.slack_action('UPEER','meeting_ack',ref) <> unavailable then raise exception '未送信の操作が通る'; end if;
  perform fm_group_connector_send_finish('slack',sid,'sent');
  if pg_temp.slack_action('UPEER','meeting_ack',ref,'a','T2','C2') <> unavailable
    or pg_temp.slack_action('UPEER','meeting_ack',ref,'a','T1','C2') <> unavailable
    or pg_temp.slack_action('UPEER','task_accept',ref) <> unavailable
    or pg_temp.slack_action('UPEER','meeting_ack',ref) <> connect
  then raise exception '別の接続のボタンか、非連携の扱いが違う'; end if;
  perform set_config('request.jwt.claim.sub',md5('button-outside')::uuid::text,true);
  begin
    perform fm_group_connector_slack_link(grp,repeat('a',64));
    raise exception 'グループ外から連携できた';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  begin
    perform fm_group_connector_slack_link(other_group,repeat('a',64));
    raise exception '別のチームで連携コードを使えた';
  exception when sqlstate 'PT409' then null; end;
  perform fm_group_connector_slack_link(grp,repeat('a',64));
  begin
    perform fm_group_connector_slack_link(grp,repeat('a',64));
    raise exception '連携コードを再利用できた';
  exception when sqlstate 'PT409' then null; end;
  if pg_temp.slack_action('UPEER','command') <> connected then raise exception '連携済みのコマンド'; end if;
  clicked_at := clock_timestamp();
  if pg_temp.slack_action('UPEER','meeting_ack',ref,acted_at=>clicked_at) <> '{"status":"attending"}'::jsonb
    then raise exception '了解を受け付けない'; end if;
  if (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = peer) is distinct from 'attending'
    then raise exception '了解で本人が出席にならない'; end if;
  if pg_temp.slack_action('UPEER','meeting_alternative',ref) <> '{"status":"async"}'::jsonb
    then raise exception '別案を受け付けない'; end if;
  if pg_temp.slack_action('UPEER','meeting_ack',ref,acted_at=>clicked_at) <> unavailable
    then raise exception '過去の回答を再度受け付けた'; end if;
  if (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = peer) is distinct from 'async'
    or (select attendance from fm_group_meeting_participants where meeting_id = meeting and user_id = owner_id) is distinct from 'declined'
  then raise exception '回答が本人に反映されないか、送信者または後からの訂正が変わった'; end if;

  perform set_config('request.jwt.claim.sub',other_member::text,true);
  if pg_temp.slack_action('UOTHER','command',null,'b') <> connect then raise exception 'コマンドで連携できない'; end if;
  perform fm_group_connector_slack_link(grp,repeat('b',64));
  if pg_temp.slack_action('UOTHER','meeting_ack',ref) <> unavailable then raise exception '非参加者が出欠を変更'; end if;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  foreach action in array array['task_decline','task_accept','withdrawn'] loop
    task := gen_random_uuid();
    req := gen_random_uuid();
    insert into fm_group_tasks(id,group_id,title,scope,due_at) values (task,grp,'資料の確認','team',current_date);
    perform fm_group_request_task(grp,task,peer,req);
    set local role service_role;
    if exists (select from fm_group_task_notice(grp,req,peer,'slack'))
      or exists (select from fm_group_task_notice(grp,req,owner_id,'line'))
      or exists (select from fm_group_task_notice(other_group,req,owner_id,'slack'))
    then raise exception '送信者・設定・グループの照合を通過'; end if;
    select * into strict target from fm_group_task_notice(grp,req,owner_id,'slack');
    if target.slack_user_id is distinct from 'UPEER' or target.title <> '資料の確認'
      or target.channel_id <> 'C1' or target.recipient <> left(peer::text,8) or target.due_at <> current_date
      or exists (select from fm_group_task_notice(grp,req,owner_id,'slack'))
      or not exists (select from fm_group_task_notice(grp,req,owner_id,'discord') where slack_user_id is null)
    then raise exception '宛先・内容・同じ依頼の重複抑止が違う'; end if;
    set local role authenticated;
    if pg_temp.slack_action('UOTHER','task_accept',target.action_id) <> unavailable
      then raise exception '依頼されていない人が回答できた'; end if;
    if exists (select from fm_group_task_assignments where task_id = task)
    then raise exception '依頼相手の同意なしで担当が付いた'; end if;
    if action = 'withdrawn' then
      perform fm_group_resolve_task_request(grp,task,req,'withdrawn');
    elsif action = 'task_accept' then
      if pg_temp.slack_action('UPEER',action,target.action_id) <> '{"status":"accepted"}'::jsonb
        then raise exception '引き受けを受け付けない'; end if;
      if not exists (select from fm_group_task_assignments where task_id = task and user_id = peer and assigned_by = peer)
      then raise exception '引き受けた依頼が担当に反映されない'; end if;
    else
      if pg_temp.slack_action('UPEER',action,target.action_id) <> '{"status":"declined"}'::jsonb
        then raise exception '見送りを受け付けない'; end if;
      if exists (select from fm_group_task_assignments where task_id = task)
        then raise exception '見送りで担当が付いた'; end if;
    end if;
    if pg_temp.slack_action('UPEER','task_accept',target.action_id) <> unavailable
      or exists (select from fm_group_task_requests where id = req)
    then raise exception '同じ依頼や撤回済みの依頼に再度回答できた'; end if;
  end loop;
  reset role;
  update fm_group_connector_connections set revision = revision + 1 where group_id = grp and provider = 'slack';
  if pg_temp.slack_action('UPEER','meeting_ack',ref) <> unavailable
    then raise exception '再接続前のボタンが使えた'; end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  perform fm_group_connector_slack_link(grp,null);
  if pg_temp.slack_action('UPEER','command',null,'c') <> connect then raise exception '解除が効かない'; end if;
  reset role;
  update fm_private.group_slack_members set expires_at = now() where slack_user_id = 'UPEER';
  set local role authenticated;
  begin
    perform fm_group_connector_slack_link(grp,repeat('c',64));
    raise exception '期限切れのコードで連携できた';
  exception when sqlstate 'PT409' then null; end;
  perform pg_temp.slack_action('UPEER','command',null,'d');
  perform pg_temp.slack_action('UPEER','command',null,'e');
  begin
    perform fm_group_connector_slack_link(grp,repeat('d',64));
    raise exception '再発行前のコードが有効';
  exception when sqlstate 'PT409' then null; end;
  perform fm_group_connector_slack_link(grp,repeat('e',64));
  perform fm_group_set_membership(grp,peer,'left');
  reset role;
  if exists (select from fm_private.group_slack_members where user_id = peer) then raise exception '退会後も連携が残る'; end if;
  set local role service_role;
  perform fm_group_connector_slack_uninstall('T1',now()-interval '1 hour');
  if pg_temp.slack_action('UOTHER','command') <> connected then raise exception '古い削除通知で無効になった'; end if;
  perform fm_group_connector_slack_uninstall('T1',clock_timestamp());
  if pg_temp.slack_action('UOTHER','command') <> unavailable then raise exception '削除後も有効'; end if;
  reset role;
  if exists (select from fm_private.group_slack_members where group_id = grp) then raise exception '削除後も連携が残る'; end if;
end $$;
rollback;
