\set ON_ERROR_STOP on
begin;
insert into auth.users select md5('slack-' || actor)::uuid from unnest(array['owner','other','member','outsider']) actor;
create function pg_temp.login(actor text) returns text language sql as
$$ select set_config('request.jwt.claim.sub', md5('slack-' || actor)::uuid::text, true) $$;
create function pg_temp.denied(cmd text, gid uuid, hash text default null) returns void language plpgsql as $$
begin
  execute cmd using gid, hash;
  raise exception 'Expected permission denial for %', cmd;
exception when insufficient_privilege then return;
end $$;
create function pg_temp.revision(gid uuid) returns bigint language sql as
$$ select revision from public.fm_group_slack_connections where group_id = gid $$;
create function pg_temp.send(gid uuid, sid uuid, rev bigint) returns text language sql as
$$ select result from public.fm_group_slack_send_begin(gid, sid, rev) $$;
select pg_temp.login('owner');
select public.fm_group_create(md5('slack-group')::uuid, 'Slack test');
insert into public.fm_group_memberships(group_id, user_id, role, status) values
  (md5('slack-group')::uuid, md5('slack-other')::uuid, 'owner', 'active'),
  (md5('slack-group')::uuid, md5('slack-member')::uuid, 'member', 'active');
set local role authenticated;
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  h text := repeat('a',64);
  complete text := 'select public.fm_group_slack_complete($2,''T1'',''workspace'',''U1'',''cipher'')';
  first_revision bigint;
begin
  perform public.fm_group_slack_begin(gid,h);
  perform pg_temp.login('other');
  perform pg_temp.denied(complete,gid,h);
  perform pg_temp.login('owner');
  if public.fm_group_slack_complete(h,'T1','workspace','U1','first') <> gid then raise exception 'wrong group'; end if;
  first_revision := pg_temp.revision(gid);
  perform pg_temp.denied(complete,gid,h);
  perform public.fm_group_slack_set_channel(gid,'C1','general');
  if pg_temp.revision(gid) <> first_revision + 1
      or not exists (select from public.fm_group_slack_connections where group_id = gid and channel_name = 'general') then
    raise exception 'channel change did not raise revision';
  end if;
  perform public.fm_group_slack_begin(gid,h);
  execute complete using gid,h;
  if pg_temp.revision(gid) <> first_revision + 2 then raise exception 'reinstall did not raise revision'; end if;
  perform pg_temp.login('member');
  if not exists (select from public.fm_group_slack_connections where group_id = gid and channel_name is null) then
    raise exception 'reinstall failed';
  end if;
  -- メンバーに見せない列と暗号文は、PostgREST の select でも関数でも読めない。
  perform pg_temp.denied('select public.fm_group_slack_token($1)',gid);
  perform pg_temp.denied('select workspace_id from public.fm_group_slack_connections',gid);
  perform pg_temp.denied('select channel_id from public.fm_group_slack_connections',gid);
  perform pg_temp.denied('select bot_user_id from public.fm_group_slack_connections',gid);
  perform pg_temp.denied('select installed_by from public.fm_group_slack_connections',gid);
  perform pg_temp.denied('select * from public.fm_group_slack_connections',gid);
  perform pg_temp.denied('select public.fm_group_slack_begin($1,$2)',gid,h);
  perform pg_temp.denied('select public.fm_group_slack_set_channel($1,''C1'',''new'')',gid);
  perform pg_temp.denied('select public.fm_group_slack_disconnect($1)',gid);
  perform pg_temp.denied(format('select public.fm_group_slack_disable($1,%s)', pg_temp.revision(gid)),gid);
  perform pg_temp.denied('select * from fm_private.group_slack_tokens',gid);
  perform pg_temp.denied('select * from fm_private.group_slack_states',gid);
  perform pg_temp.denied('select * from fm_private.group_slack_revisions',gid);
  perform pg_temp.denied('delete from public.fm_group_slack_connections',gid);
  perform pg_temp.denied('insert into public.fm_muripo_sends values ($1,$1,''slack'',''sent'')',gid);
  perform pg_temp.login('outsider');
  if exists (select from public.fm_group_slack_connections) then raise exception 'RLS failed'; end if;
  perform pg_temp.denied('select public.fm_group_slack_token($1)',gid);
  perform pg_temp.login('owner');
  perform pg_temp.denied('select public.fm_group_slack_token($1)',gid);
  perform public.fm_group_slack_begin(gid,h);
end $$;
reset role;
set local role anon;
select pg_temp.denied('select public.fm_group_slack_token($1)', md5('slack-group')::uuid);
select pg_temp.denied('select group_id from public.fm_group_slack_connections', md5('slack-group')::uuid);
reset role;
set local role service_role;
do $$
begin
  if (select token_cipher from public.fm_group_slack_token(md5('slack-group')::uuid)) is distinct from 'cipher' then
    raise exception 'service role cannot read the cipher';
  end if;
end $$;
reset role;
set local role authenticated;

-- 流れB の「送る」: 送信操作の ID は1回だけ、照合が合わなければ送らない、記録は本人だけ。
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  rev bigint;
  first_send uuid := gen_random_uuid();
  stale uuid := gen_random_uuid();
  got record;
begin
  perform public.fm_group_slack_set_channel(gid,'C1','general');
  rev := pg_temp.revision(gid);
  perform pg_temp.login('member');
  if pg_temp.send(gid, first_send, rev) <> 'send' then raise exception 'send not allowed'; end if;
  if pg_temp.send(gid, first_send, rev) <> 'sending' then raise exception 'duplicate send while sending'; end if;
  perform pg_temp.login('other');
  perform pg_temp.denied(format('select public.fm_group_slack_send_finish(%L,''sent'')', first_send),gid);
  if exists (select from public.fm_muripo_sends) then raise exception 'sends leaked to another user'; end if;
  -- 他のメンバーが同じ sendId を使っても、本人の行が別にできるだけで、メンバーの記録には触れない。
  if pg_temp.send(gid, first_send, rev) <> 'send' then raise exception 'send id shared across users'; end if;
  perform public.fm_group_slack_send_finish(first_send, 'failed');
  perform pg_temp.login('member');
  if (select result from public.fm_muripo_sends where send_id = first_send) <> 'sending' then
    raise exception 'another user changed the send record';
  end if;
  perform public.fm_group_slack_send_finish(first_send, 'sent');
  perform pg_temp.denied(format('select public.fm_group_slack_send_finish(%L,''failed'')', first_send),gid);
  select * into got from public.fm_group_slack_send_begin(gid, first_send, rev - 1);
  if got.result <> 'sent' or got.channel_name <> 'general' or got.revision <> rev then
    raise exception 'duplicate send did not return the first result';
  end if;
  select * into got from public.fm_group_slack_send_begin(gid, stale, rev - 1);
  if got.result <> 'rejected_changed' or got.channel_name <> 'general' or got.revision <> rev then
    raise exception 'stale revision was not rejected';
  end if;
  if pg_temp.send(gid, stale, rev) <> 'rejected_changed' then raise exception 'rejected send id was reused'; end if;
  if (select count(*) from public.fm_muripo_sends) <> 2 then raise exception 'own sends not readable'; end if;
  perform pg_temp.login('outsider');
  perform pg_temp.denied(format('select public.fm_group_slack_send_begin($1,%L,%s)', gen_random_uuid(), rev),gid);
  perform pg_temp.login('owner');
  perform pg_temp.denied('select public.fm_group_slack_send_finish($1,''sent'')',gid);
end $$;

-- メンバー・owner は、send_finish でも disable の直呼びでも接続を無効にできない。無効にするのは service role だけ。
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  rev bigint := pg_temp.revision(gid);
  revoked uuid := gen_random_uuid();
begin
  perform pg_temp.login('member');
  if pg_temp.send(gid, revoked, rev) <> 'send' then raise exception 'send not allowed'; end if;
  begin
    perform public.fm_group_slack_send_finish(revoked, 'revoked');
    raise exception 'send_finish accepted revoked';
  exception when check_violation then null;
  end;
  perform public.fm_group_slack_send_finish(revoked, 'failed');
  if (select result from public.fm_muripo_sends where send_id = revoked) <> 'failed'
      or (select disabled_at from public.fm_group_slack_connections) is not null then
    raise exception 'member send_finish touched the connection';
  end if;
  perform pg_temp.denied(format('select public.fm_group_slack_disable($1,%s)', rev),gid);
  perform pg_temp.login('owner');
  perform pg_temp.denied(format('select public.fm_group_slack_disable($1,%s)', rev),gid);
  if (select disabled_at from public.fm_group_slack_connections) is not null then raise exception 'authenticated disabled the connection'; end if;
end $$;
reset role;
select set_config('slack_test.revision', pg_temp.revision(md5('slack-group')::uuid)::text, true);
set local role anon;
select pg_temp.denied(format('select public.fm_group_slack_disable($1,%s)', current_setting('slack_test.revision')),
  md5('slack-group')::uuid);
reset role;
-- 失効を受けたトークンの revision が古ければ（その間に再導入・投稿先の変更があれば）、いまの接続は無効にしない。
set local role service_role;
select public.fm_group_slack_disable(md5('slack-group')::uuid, current_setting('slack_test.revision')::bigint - 1);
reset role;
do $$
begin
  if (select disabled_at from public.fm_group_slack_connections) is not null then
    raise exception 'stale revision disabled the current connection';
  end if;
end $$;
set local role service_role;
select public.fm_group_slack_disable(md5('slack-group')::uuid, current_setting('slack_test.revision')::bigint);
reset role;
do $$
begin
  if (select disabled_at from public.fm_group_slack_connections) is null then raise exception 'current revision was not disabled'; end if;
end $$;
set local role authenticated;

-- 失効で無効になった接続には送らない。再導入で戻る。
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  rev bigint := pg_temp.revision(gid);
  got record;
begin
  perform pg_temp.login('member');
  select * into got from public.fm_group_slack_send_begin(gid, gen_random_uuid(), rev);
  if got.result <> 'rejected_changed' or not got.disabled then raise exception 'disabled connection still sends'; end if;
  perform pg_temp.login('owner');
  perform public.fm_group_slack_begin(gid, repeat('e',64));
  perform public.fm_group_slack_complete(repeat('e',64),'T1','workspace','U1','cipher');
  if (select disabled_at from public.fm_group_slack_connections) is not null then raise exception 'reinstall did not enable'; end if;
end $$;
reset role;
update fm_private.group_slack_states set expires_at = now() where group_id = md5('slack-group')::uuid;
set local role authenticated;
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  before_disconnect bigint := pg_temp.revision(gid);
begin
  perform pg_temp.denied('select public.fm_group_slack_complete($2,''T1'',''team'',''U1'',''cipher'')',gid,repeat('a',64));
  perform public.fm_group_slack_begin(gid, repeat('b',64));
  perform public.fm_group_slack_disconnect(gid);
  perform pg_temp.denied('select public.fm_group_slack_complete($2,''T1'',''team'',''U1'',''cipher'')',gid,repeat('b',64));
  if exists (select from public.fm_group_slack_connections) then raise exception 'disconnect failed'; end if;
  -- 解除前の revision は再導入しても使えない。
  perform public.fm_group_slack_begin(gid, repeat('f',64));
  perform public.fm_group_slack_complete(repeat('f',64),'T1','team','U1','cipher');
  if pg_temp.revision(gid) <= before_disconnect + 1 then raise exception 'revision reused after disconnect'; end if;
end $$;
reset role;

-- 停止したグループ: 導入・投稿先の変更・送信は止まり、owner の解除だけは通る。
update public.fm_group_groups set status = 'stopped' where id = md5('slack-group')::uuid;
set local role authenticated;
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  rev bigint := pg_temp.revision(gid);
begin
  perform pg_temp.login('owner');
  perform pg_temp.denied('select public.fm_group_slack_begin($1,$2)',gid,repeat('c',64));
  perform pg_temp.denied('select public.fm_group_slack_set_channel($1,''C1'',''general'')',gid);
  perform pg_temp.login('member');
  perform pg_temp.denied(format('select public.fm_group_slack_send_begin($1,%L,%s)', gen_random_uuid(), rev),gid);
  perform pg_temp.denied('select public.fm_group_slack_disconnect($1)',gid);
  perform pg_temp.login('owner');
  perform public.fm_group_slack_disconnect(gid);
  if exists (select from public.fm_group_slack_connections) then raise exception 'stopped group could not disconnect'; end if;
end $$;
reset role;
update public.fm_group_groups set status = 'active' where id = md5('slack-group')::uuid;
set local role authenticated;
select pg_temp.login('owner');
select public.fm_group_slack_begin(md5('slack-group')::uuid, repeat('c',64));
reset role;
update public.fm_group_memberships set role = 'member'
  where group_id = md5('slack-group')::uuid and user_id = md5('slack-owner')::uuid;
set local role authenticated;
select pg_temp.denied('select public.fm_group_slack_complete($2,''T1'',''team'',''U1'',''cipher'')',
  md5('slack-group')::uuid, repeat('c',64));
rollback;
