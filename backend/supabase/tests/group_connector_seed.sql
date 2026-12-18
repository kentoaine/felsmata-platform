-- 実際の旧 RPC から接続・暗号文・送信記録・導入中の state を作る。
insert into auth.users values (md5('connector-owner')::uuid), (md5('connector-member')::uuid);
select set_config('request.jwt.claim.sub', md5('connector-owner')::uuid::text, false);
select public.fm_group_create(md5('connector-team')::uuid, '移行');
insert into public.fm_group_memberships(group_id, user_id, role, status)
  values (md5('connector-team')::uuid, md5('connector-member')::uuid, 'member', 'active');
select public.fm_group_slack_begin(md5('connector-team')::uuid, repeat('1',64));
select public.fm_group_slack_complete(md5('connector-owner')::uuid, repeat('1',64), 'T1', '旧接続', 'U1', 'fixture');
select public.fm_group_slack_set_channel(md5('connector-owner')::uuid, md5('connector-team')::uuid, 1, 'C1', 'general');
select * from public.fm_group_slack_send_begin(md5('connector-team')::uuid, md5('connector-sent')::uuid, 2);
select public.fm_group_slack_send_finish(md5('connector-sent')::uuid, 'sent');
select public.fm_group_slack_begin(md5('connector-team')::uuid, repeat('2',64));
