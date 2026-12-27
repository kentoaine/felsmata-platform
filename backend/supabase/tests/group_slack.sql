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
$$ select revision from public.fm_group_connector_connections where group_id = gid $$;
create function pg_temp.send(gid uuid, sid uuid, rev bigint) returns text language sql as
$$ select result from public.fm_group_connector_send_begin(gid,'slack', sid, rev) $$;
-- 導入の完了と投稿先の設定は Worker の service role だけが呼ぶ。API と同じく、本人の ID を引数で渡す。
create function pg_temp.complete(actor text, hash text, workspace text default 'T1', cipher text default 'cipher')
returns uuid language plpgsql as $$
declare caller text := current_user; gid uuid;
begin
  set local role service_role;
  gid := public.fm_group_connector_complete('slack',md5('slack-' || actor)::uuid, hash, workspace, 'workspace', 'U1', cipher,null);
  execute format('set local role %I', caller);
  return gid;
end $$;
create function pg_temp.set_channel(actor text, gid uuid, channel text, name text, rev bigint default null)
returns void language plpgsql as $$
declare caller text := current_user; read_revision bigint := coalesce(rev, pg_temp.revision(gid));
begin
  set local role service_role;
  perform public.fm_group_connector_set_channel('slack',md5('slack-' || actor)::uuid, gid, read_revision, channel, name);
  execute format('set local role %I', caller);
end $$;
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
  first_revision bigint;
begin
  perform public.fm_group_connector_begin(gid,'slack',h);
  -- owner でも、導入の完了と投稿先の設定を PostgREST から直接は呼べない。
  perform pg_temp.denied('select public.fm_group_connector_complete(''slack'',md5(''slack-owner'')::uuid,$2,''T1'',''w'',''U1'',''c'',null)',gid,h);
  perform pg_temp.denied('select public.fm_group_connector_set_channel(''slack'',md5(''slack-owner'')::uuid,$1,1,''C1'',''general'')',gid);
  -- service role でも、state を始めた本人でなければ（同じグループの別の owner でも）完了しない。
  perform pg_temp.denied('select pg_temp.complete(''other'',$2)',gid,h);
  if pg_temp.complete('owner',h,'T1','first') <> gid then raise exception 'wrong group'; end if;
  first_revision := pg_temp.revision(gid);
  perform pg_temp.denied('select pg_temp.complete(''owner'',$2)',gid,h);
  -- 投稿先は、DB でも本人が owner かを確かめる。
  perform pg_temp.denied('select pg_temp.set_channel(''member'',$1,''C1'',''general'')',gid);
  perform pg_temp.set_channel('owner',gid,'C1','general');
  if pg_temp.revision(gid) <> first_revision + 1
      or not exists (select from public.fm_group_connector_connections where group_id = gid and channel_name = 'general') then
    raise exception 'channel change did not raise revision';
  end if;
  -- 一覧を読んだときの revision が古ければ（その間に再導入・投稿先の変更があれば）書かずに 409。
  begin
    perform pg_temp.set_channel('owner',gid,'C2','stale',first_revision);
    raise exception 'stale channel list was saved';
  exception when sqlstate 'PT409' then null;
  end;
  perform public.fm_group_connector_begin(gid,'slack',h);
  perform pg_temp.complete('owner',h);
  if pg_temp.revision(gid) <> first_revision + 2 then raise exception 'reinstall did not raise revision'; end if;
  perform pg_temp.login('member');
  if not exists (select from public.fm_group_connector_connections where group_id = gid and channel_name is null) then
    raise exception 'reinstall failed';
  end if;
  -- メンバーに見せるのは provider・状態・名前・revision だけ。接続の id、見せない列と暗号文は、PostgREST の select でも関数でも読めない。
  if not exists (select from public.fm_group_connector_connections
      where group_id = gid and provider = 'slack' and status = 'active') then
    raise exception 'provider and status not readable';
  end if;
  perform pg_temp.denied('select id from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select disabled_at from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select public.fm_group_connector_target($1,''slack'')',gid);
  perform pg_temp.denied('select workspace_id from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select channel_id from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select bot_user_id from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select installed_by from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select * from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('select public.fm_group_connector_begin($1,''slack'',$2)',gid,h);
  perform pg_temp.denied('select public.fm_group_connector_set_channel(''slack'',md5(''slack-member'')::uuid,$1,1,''C1'',''new'')',gid);
  perform pg_temp.denied(format('select public.fm_group_connector_disconnect($1,''slack'',%s)', pg_temp.revision(gid)),gid);
  perform pg_temp.denied(format('select public.fm_group_connector_disable($1,''slack'',%s)', pg_temp.revision(gid)),gid);
  perform pg_temp.denied('select * from fm_private.group_connector_tokens',gid);
  perform pg_temp.denied('select * from fm_private.group_connector_states',gid);
  perform pg_temp.denied('select * from fm_private.group_connector_revisions',gid);
  perform pg_temp.denied('delete from public.fm_group_connector_connections',gid);
  perform pg_temp.denied('insert into public.fm_muripo_sends values ($1,$1,''slack'',''sent'')',gid);
  perform pg_temp.login('outsider');
  if exists (select from public.fm_group_connector_connections) then raise exception 'RLS failed'; end if;
  perform pg_temp.denied('select public.fm_group_connector_target($1,''slack'')',gid);
  perform pg_temp.login('owner');
  perform pg_temp.denied('select public.fm_group_connector_target($1,''slack'')',gid);
  perform public.fm_group_connector_begin(gid,'slack',h);
end $$;
reset role;
set local role anon;
select pg_temp.denied('select public.fm_group_connector_target($1,''slack'')', md5('slack-group')::uuid);
select pg_temp.denied('select public.fm_group_connector_complete(''slack'',md5(''slack-owner'')::uuid,$2,''T1'',''w'',''U1'',''c'',null)',
  md5('slack-group')::uuid, repeat('a',64));
select pg_temp.denied('select group_id from public.fm_group_connector_connections', md5('slack-group')::uuid);
reset role;
set local role service_role;
do $$
begin
  if (select token_cipher from public.fm_group_connector_target(md5('slack-group')::uuid,'slack')) is distinct from 'cipher' then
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
  perform pg_temp.set_channel('owner',gid,'C1','general');
  rev := pg_temp.revision(gid);
  perform pg_temp.login('member');
  if pg_temp.send(gid, first_send, rev) <> 'send' then raise exception 'send not allowed'; end if;
  if pg_temp.send(gid, first_send, rev) <> 'sending' then raise exception 'duplicate send while sending'; end if;
  perform pg_temp.login('other');
  perform pg_temp.denied(format('select public.fm_group_connector_send_finish(''slack'',%L,''sent'')', first_send),gid);
  if exists (select from public.fm_muripo_sends) then raise exception 'sends leaked to another user'; end if;
  -- 他のメンバーが同じ sendId を使っても、本人の行が別にできるだけで、メンバーの記録には触れない。
  if pg_temp.send(gid, first_send, rev) <> 'send' then raise exception 'send id shared across users'; end if;
  perform public.fm_group_connector_send_finish('slack',first_send, 'failed');
  perform pg_temp.login('member');
  if (select result from public.fm_muripo_sends where send_id = first_send) <> 'sending' then
    raise exception 'another user changed the send record';
  end if;
  perform public.fm_group_connector_send_finish('slack',first_send, 'sent');
  perform pg_temp.denied(format('select public.fm_group_connector_send_finish(''slack'',%L,''failed'')', first_send),gid);
  select * into got from public.fm_group_connector_send_begin(gid,'slack', first_send, rev - 1);
  if got.result <> 'sent' or got.channel_name <> 'general' or got.revision <> rev then
    raise exception 'duplicate send did not return the first result';
  end if;
  select * into got from public.fm_group_connector_send_begin(gid,'slack', stale, rev - 1);
  if got.result <> 'rejected_changed' or got.channel_name <> 'general' or got.revision <> rev then
    raise exception 'stale revision was not rejected';
  end if;
  if pg_temp.send(gid, stale, rev) <> 'rejected_changed' then raise exception 'rejected send id was reused'; end if;
  if (select count(*) from public.fm_muripo_sends) <> 2 then raise exception 'own sends not readable'; end if;
  perform pg_temp.login('outsider');
  perform pg_temp.denied(format('select public.fm_group_connector_send_begin($1,''slack'',%L,%s)', gen_random_uuid(), rev),gid);
  perform pg_temp.login('owner');
  perform pg_temp.denied('select public.fm_group_connector_send_finish(''slack'',$1,''sent'')',gid);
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
    perform public.fm_group_connector_send_finish('slack',revoked, 'revoked');
    raise exception 'send_finish accepted revoked';
  exception when check_violation then null;
  end;
  perform public.fm_group_connector_send_finish('slack',revoked, 'failed');
  if (select result from public.fm_muripo_sends where send_id = revoked) <> 'failed'
      or (select status from public.fm_group_connector_connections) <> 'active' then
    raise exception 'member send_finish touched the connection';
  end if;
  perform pg_temp.denied(format('select public.fm_group_connector_disable($1,''slack'',%s)', rev),gid);
  perform pg_temp.login('owner');
  perform pg_temp.denied(format('select public.fm_group_connector_disable($1,''slack'',%s)', rev),gid);
  if (select status from public.fm_group_connector_connections) <> 'active' then raise exception 'authenticated disabled the connection'; end if;
end $$;
reset role;
select set_config('slack_test.revision', pg_temp.revision(md5('slack-group')::uuid)::text, true);
set local role anon;
select pg_temp.denied(format('select public.fm_group_connector_disable($1,''slack'',%s)', current_setting('slack_test.revision')),
  md5('slack-group')::uuid);
reset role;
-- 失効を受けたトークンの revision が古ければ（その間に再導入・投稿先の変更があれば）、いまの接続は無効にしない。
set local role service_role;
select public.fm_group_connector_disable(md5('slack-group')::uuid,'slack', current_setting('slack_test.revision')::bigint - 1);
reset role;
do $$
begin
  if (select disabled_at from public.fm_group_connector_connections) is not null then
    raise exception 'stale revision disabled the current connection';
  end if;
end $$;
set local role service_role;
select public.fm_group_connector_disable(md5('slack-group')::uuid,'slack', current_setting('slack_test.revision')::bigint);
reset role;
do $$
begin
  if (select disabled_at from public.fm_group_connector_connections) is null
      or (select status from public.fm_group_connector_connections) <> 'revoked' then
    raise exception 'current revision was not disabled';
  end if;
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
  if (select status from public.fm_group_connector_connections) <> 'revoked' then raise exception 'member cannot see revoked'; end if;
  select * into got from public.fm_group_connector_send_begin(gid,'slack', gen_random_uuid(), rev);
  if got.result <> 'rejected_changed' or not got.disabled then raise exception 'disabled connection still sends'; end if;
  perform pg_temp.login('owner');
  -- 無効の接続には投稿先を設定しない。
  begin
    perform pg_temp.set_channel('owner',gid,'C1','general');
    raise exception 'channel set on a revoked connection';
  exception when sqlstate 'PT409' then null;
  end;
  perform public.fm_group_connector_begin(gid,'slack', repeat('e',64));
  perform pg_temp.complete('owner', repeat('e',64));
  if (select status from public.fm_group_connector_connections) <> 'active' then raise exception 'reinstall did not enable'; end if;
end $$;
reset role;
update fm_private.group_connector_states set expires_at = now() where group_id = md5('slack-group')::uuid;
set local role authenticated;
do $$
declare
  gid uuid := md5('slack-group')::uuid;
  before_disconnect bigint := pg_temp.revision(gid);
begin
  perform pg_temp.denied('select pg_temp.complete(''owner'',$2)',gid,repeat('a',64));
  perform public.fm_group_connector_begin(gid,'slack', repeat('b',64));
  -- 読んだ revision が古ければ（その間に再導入されていれば）消さずに 409。
  begin
    perform public.fm_group_connector_disconnect(gid,'slack', before_disconnect - 1);
    raise exception 'stale revision disconnected';
  exception when sqlstate 'PT409' then null;
  end;
  if pg_temp.revision(gid) is distinct from before_disconnect then raise exception 'stale disconnect removed the connection'; end if;
  if not public.fm_group_connector_disconnect(gid,'slack', before_disconnect) then raise exception 'only connection was not revocable'; end if;
  -- 接続を消した解除は、導入の途中の state も消す。
  perform pg_temp.denied('select pg_temp.complete(''owner'',$2)',gid,repeat('b',64));
  if exists (select from public.fm_group_connector_connections) then raise exception 'disconnect failed'; end if;
  -- 解除前の revision は再導入しても使えない。
  perform public.fm_group_connector_begin(gid,'slack', repeat('f',64));
  perform pg_temp.complete('owner', repeat('f',64));
  if pg_temp.revision(gid) <= before_disconnect + 1 then raise exception 'revision reused after disconnect'; end if;
end $$;
reset role;

-- 共有 Bot: 同じワークスペースの有効な接続がほかのグループに残る間は、解除しても失効させない（false）。
-- 最後の有効な接続の解除で true。無効（revoked）の接続は残っていても数えない。接続が無いときは false。
set local role authenticated;
do $$
declare
  a uuid := md5('slack-shared-a')::uuid;
  b uuid := md5('slack-shared-b')::uuid;
  c uuid := md5('slack-shared-c')::uuid;
  i int := 0;
  g uuid;
begin
  perform pg_temp.login('owner');
  foreach g in array array[a, b, c] loop
    i := i + 1;
    perform public.fm_group_create(g, 'Shared ' || i);
    perform public.fm_group_connector_begin(g,'slack', repeat(i::text, 64));
    perform pg_temp.complete('owner', repeat(i::text, 64), 'T9');
  end loop;
  if public.fm_group_connector_disconnect(a,'slack', pg_temp.revision(a)) then raise exception 'revocable while other groups share the bot'; end if;
  if pg_temp.revision(a) is not null then raise exception 'shared disconnect did not remove the connection'; end if;
  if pg_temp.revision(b) is null or pg_temp.revision(c) is null then raise exception 'disconnect removed another group'; end if;
end $$;
reset role;
update public.fm_group_connector_connections set disabled_at = now() where group_id = md5('slack-shared-b')::uuid;
set local role authenticated;
do $$
declare
  b uuid := md5('slack-shared-b')::uuid;
  c uuid := md5('slack-shared-c')::uuid;
begin
  perform pg_temp.login('owner');
  if not public.fm_group_connector_disconnect(c,'slack', pg_temp.revision(c)) then raise exception 'last active connection was not revocable'; end if;
  if not public.fm_group_connector_disconnect(b,'slack', pg_temp.revision(b)) then raise exception 'disabled last connection was not revocable'; end if;
  if public.fm_group_connector_disconnect(b,'slack', null) then raise exception 'empty disconnect was revocable'; end if;
  -- 暗号文を読み出せず revision が分からない（null）ときは、無条件に消す。
  perform public.fm_group_connector_begin(b,'slack', repeat('4', 64));
  perform pg_temp.complete('owner', repeat('4', 64), 'T9');
  if not public.fm_group_connector_disconnect(b,'slack', null) then raise exception 'unknown revision disconnect was not revocable'; end if;
  if pg_temp.revision(b) is not null then raise exception 'unknown revision disconnect kept the connection'; end if;
end $$;

-- 照合していないワークスペース ID: 誰でもグループを作れるが、authenticated は導入を完了できないので、
-- 本物のグループと同じワークスペース ID の偽の接続を作って、その最後の解除の失効を止めることはできない。
do $$
declare
  real_group uuid := md5('slack-real')::uuid;
  fake_group uuid := md5('slack-fake')::uuid;
begin
  perform pg_temp.login('owner');
  perform public.fm_group_create(real_group, 'Real');
  perform public.fm_group_connector_begin(real_group,'slack', repeat('5', 64));
  perform pg_temp.complete('owner', repeat('5', 64), 'T7');
  perform pg_temp.login('outsider');
  perform public.fm_group_create(fake_group, 'Fake');
  perform public.fm_group_connector_begin(fake_group,'slack', repeat('6', 64));
  perform pg_temp.denied('select public.fm_group_connector_complete(''slack'',md5(''slack-outsider'')::uuid,$2,''T7'',''w'',''U1'',''c'',null)',
    fake_group, repeat('6', 64));
  perform pg_temp.denied('select public.fm_group_connector_set_channel(''slack'',md5(''slack-outsider'')::uuid,$1,1,''C1'',''x'')', fake_group);
  if pg_temp.revision(fake_group) is not null then raise exception 'authenticated created a connection'; end if;
  perform pg_temp.login('owner');
  if not public.fm_group_connector_disconnect(real_group,'slack', pg_temp.revision(real_group)) then
    raise exception 'fake workspace blocked the last disconnect';
  end if;
end $$;

-- 接続が無いときの解除は、導入の途中の state を消さない（そのコールバックは通る）。
do $$
declare pending uuid := md5('slack-pending')::uuid;
begin
  perform pg_temp.login('owner');
  perform public.fm_group_create(pending, 'Pending');
  perform public.fm_group_connector_begin(pending,'slack', repeat('7', 64));
  if public.fm_group_connector_disconnect(pending,'slack', null) then raise exception 'empty disconnect was revocable'; end if;
  if pg_temp.complete('owner', repeat('7', 64), 'T8') <> pending then raise exception 'pending install failed'; end if;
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
  perform pg_temp.denied('select public.fm_group_connector_begin($1,''slack'',$2)',gid,repeat('c',64));
  perform pg_temp.denied('select pg_temp.set_channel(''owner'',$1,''C1'',''general'')',gid);
  perform pg_temp.login('member');
  perform pg_temp.denied(format('select public.fm_group_connector_send_begin($1,''slack'',%L,%s)', gen_random_uuid(), rev),gid);
  perform pg_temp.denied(format('select public.fm_group_connector_disconnect($1,''slack'',%s)', rev),gid);
  perform pg_temp.login('owner');
  perform public.fm_group_connector_disconnect(gid,'slack', rev);
  if exists (select from public.fm_group_connector_connections where group_id = gid) then
    raise exception 'stopped group could not disconnect';
  end if;
end $$;
reset role;
update public.fm_group_groups set status = 'active' where id = md5('slack-group')::uuid;
set local role authenticated;
select pg_temp.login('owner');
select public.fm_group_connector_begin(md5('slack-group')::uuid,'slack', repeat('c',64));
reset role;
update public.fm_group_memberships set role = 'member'
  where group_id = md5('slack-group')::uuid and user_id = md5('slack-owner')::uuid;
set local role authenticated;
select pg_temp.denied('select pg_temp.complete(''owner'',$2)', md5('slack-group')::uuid, repeat('c',64));
rollback;

\ir group_slack_actions.sql
