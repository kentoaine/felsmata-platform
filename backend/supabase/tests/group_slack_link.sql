savepoint slack_link;
do $$
declare
  grp uuid := md5('button-group')::uuid;
  other_grp uuid := md5('button-other-group')::uuid;
  peer uuid := md5('button-peer')::uuid;
  issued jsonb; code text; expiry timestamptz; before_issue timestamptz; i int;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',peer::text,true);
  before_issue := clock_timestamp();
  issued := fm_group_connector_slack_link(grp);
  code := issued->>'code';
  expiry := (issued->>'expires_at')::timestamptz;
  if code is null or code !~ '^[A-HJ-NP-Z2-9]{10}$' or expiry is null
    or expiry not between before_issue + interval '10 minutes' and clock_timestamp() + interval '10 minutes'
    or fm_group_connector_slack_linked(grp) then raise exception 'コードの形か有効期限、未連携の状態が違う'; end if;
  perform pg_temp.slack_action('UPEER','command');
  perform pg_temp.slack_action('UPEER','command');
  reset role;
  if (select count(*) from fm_private.group_slack_members where group_id = grp) <> 1
    or not exists (select from fm_private.group_slack_members where group_id = grp and user_id = peer
      and slack_user_id is null and code_hash = encode(sha256(convert_to(code,'UTF8')),'hex') and expires_at = expiry)
    then raise exception 'コマンドの再送が Web のコードを変更した'; end if;

  for i in 1..5 loop
    if pg_temp.try_link('UPEER','invalid') <> 'invalid' then raise exception '5回未満で試行を止めた'; end if;
  end loop;
  if pg_temp.try_link('UPEER',code) <> 'limited' then raise exception '連続失敗後もコードを照合した'; end if;
  set local role authenticated;
  issued := fm_group_connector_slack_link(other_grp);
  if pg_temp.try_link('UPEER',issued->>'code','T2') <> 'linked' then raise exception '別ワークスペースにも制限が掛かった'; end if;
  reset role;
  update fm_private.group_slack_link_failures set expires_at = now()-interval '1 second'
    where workspace_id = 'T1' and slack_user_id = 'UPEER';
  if pg_temp.try_link('UPEER',code) <> 'linked' then raise exception '制限が解除されない'; end if;
  if exists (select from fm_private.group_slack_link_failures where slack_user_id = 'UPEER')
    or exists (select from fm_private.group_slack_members where user_id = peer and (code_hash is not null or expires_at is not null))
    then raise exception '成功後もコードか失敗回数が残った'; end if;
  set local role authenticated;
  perform fm_group_connector_slack_unlink(grp);
  code := fm_group_connector_slack_link(grp)->>'code';
  perform fm_group_connector_slack_unlink(grp);
  if pg_temp.try_link('UPEER',code) <> 'invalid' then raise exception '解除前の未使用コードが使えた'; end if;

  code := fm_group_connector_slack_link(grp)->>'code';
  reset role;
  update fm_group_groups set status = 'stopped' where id = grp;
  set local role authenticated;
  if pg_temp.try_link('UPEER',code) <> 'invalid' or fm_group_connector_slack_link(grp) <> '{"error":"slack_not_connected"}'::jsonb
    then raise exception '停止中のチームで連携できた'; end if;
  reset role;
  update fm_group_groups set status = 'active' where id = grp;
  update fm_group_connector_connections set disabled_at = now() where group_id = grp and provider = 'slack';
  set local role authenticated;
  if pg_temp.try_link('UPEER',code) <> 'invalid' or fm_group_connector_slack_link(grp) <> '{"error":"slack_not_connected"}'::jsonb
    then raise exception '無効な接続で連携できた'; end if;
  reset role;
  delete from fm_group_connector_connections where group_id = grp and provider = 'slack';
  set local role authenticated;
  if fm_group_connector_slack_link(grp) <> '{"error":"slack_not_connected"}'::jsonb
    then raise exception '接続がないのに発行できた'; end if;
end $$;
rollback to slack_link;
