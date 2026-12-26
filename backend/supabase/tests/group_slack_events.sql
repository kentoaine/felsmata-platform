savepoint slack_events;
insert into fm_private.group_connector_tokens(group_id,provider,token_cipher)
  values (md5('button-group')::uuid,'slack','fixture'), (md5('button-other-group')::uuid,'slack','other');
insert into fm_private.group_slack_members(group_id,slack_user_id,user_id)
  values (md5('button-group')::uuid,'UPEER',md5('button-peer')::uuid);
insert into fm_private.group_slack_events(event_id,processed_at) values ('EvOld',now()-interval '25 hours');
do $$
declare
  grp uuid := md5('button-group')::uuid;
  other_grp uuid := md5('button-other-group')::uuid;
  first_connection jsonb := jsonb_build_object('group_id',grp,'revision',3);
  reinstalled jsonb := jsonb_build_object('group_id',grp,'revision',4);
  other_connection jsonb := jsonb_build_object('group_id',other_grp,'revision',2);
  target jsonb;
begin
  set local role service_role;
  target := fm_group_connector_slack_event_targets('T1','EvBot',array['U1']);
  if target is distinct from jsonb_build_array(first_connection || '{"token_cipher":"fixture"}'::jsonb)
    or fm_group_connector_slack_event_targets('T1','EvBot',array['U2']) is distinct from '[]'::jsonb
    or fm_group_connector_slack_event_targets('T1','EvRemoved',null) is distinct from target
    then raise exception '対象のワークスペースと失効した Bot の照合が違う'; end if;
  perform fm_group_connector_slack_uninstall('T1','EvBot',jsonb_build_array(first_connection,other_connection));
  reset role;
  if exists (select from fm_private.group_slack_events where event_id = 'EvOld')
    or exists (select from fm_group_connector_connections where group_id = grp and provider = 'slack' and disabled_at is null)
    or exists (select from fm_private.group_slack_members where group_id = grp)
    or exists (select from fm_group_connector_connections where group_id = other_grp and disabled_at is not null)
    then raise exception '失効の範囲、本人連携の解除、古いイベントの掃除が違う'; end if;
  update fm_group_connector_connections set disabled_at = null, revision = 4, updated_at = clock_timestamp()
    where group_id = grp and provider = 'slack';
  insert into fm_private.group_slack_members(group_id,slack_user_id,user_id)
    values (grp,'UPEER',md5('button-peer')::uuid);
  set local role service_role;
  if fm_group_connector_slack_event_targets('T1','EvBot',array['U1']) is not null
    then raise exception '処理済みのイベントで再導入後の接続を照会した'; end if;
  perform fm_group_connector_slack_uninstall('T1','EvBot',jsonb_build_array(reinstalled));
  perform fm_group_connector_slack_uninstall('T1','EvRemoved',jsonb_build_array(first_connection));
  perform fm_group_connector_slack_uninstall('T1','EvValid','[]');
  if pg_temp.slack_action('UPEER','command') is distinct from jsonb_build_object('status','connected','group_id',grp)
    then raise exception '再送や確認中の再導入で新しい接続が無効になった'; end if;
  perform fm_group_connector_slack_uninstall('T1','EvNext',jsonb_build_array(reinstalled));
  if pg_temp.slack_action('UPEER','command') <> '{"status":"unavailable"}'::jsonb
    then raise exception '再導入後の新しい失効を処理できなかった'; end if;
end $$;
rollback to slack_events;
