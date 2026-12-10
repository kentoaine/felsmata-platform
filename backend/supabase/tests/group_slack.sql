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
begin
  perform public.fm_group_slack_begin(gid,h);
  perform pg_temp.login('other');
  perform pg_temp.denied(complete,gid,h);
  perform pg_temp.login('owner');
  if public.fm_group_slack_complete(h,'T1','workspace','U1','first') <> gid then raise exception 'wrong group'; end if;
  perform pg_temp.denied(complete,gid,h);
  perform public.fm_group_slack_set_channel(gid,'C1','general');
  if not exists (select from public.fm_group_slack_connections where group_id = gid and channel_id = 'C1') then
    raise exception 'channel missing';
  end if;
  perform public.fm_group_slack_begin(gid,h);
  execute complete using gid,h;
  perform pg_temp.login('member');
  if not exists (select from public.fm_group_slack_connections where group_id = gid and channel_id is null)
      or public.fm_group_slack_token(gid) is distinct from 'cipher' then raise exception 'reinstall failed'; end if;
  perform pg_temp.denied('select public.fm_group_slack_begin($1,$2)',gid,h);
  perform pg_temp.denied('select public.fm_group_slack_set_channel($1,''C1'',''new'')',gid);
  perform pg_temp.denied('select public.fm_group_slack_disconnect($1)',gid);
  perform pg_temp.denied('select * from fm_private.group_slack_tokens',gid);
  perform pg_temp.denied('select * from fm_private.group_slack_states',gid);
  perform pg_temp.denied('delete from public.fm_group_slack_connections',gid);
  perform pg_temp.login('outsider');
  if exists (select from public.fm_group_slack_connections) then raise exception 'RLS failed'; end if;
  perform pg_temp.denied('select public.fm_group_slack_token($1)',gid);
  perform pg_temp.login('owner');
  perform public.fm_group_slack_begin(gid,h);
end $$;
reset role;
update fm_private.group_slack_states set expires_at = now() where group_id = md5('slack-group')::uuid;
set local role authenticated;
do $$
declare gid uuid := md5('slack-group')::uuid;
begin
  perform pg_temp.denied('select public.fm_group_slack_complete($2,''T1'',''team'',''U1'',''cipher'')',gid,repeat('a',64));
  perform public.fm_group_slack_begin(gid, repeat('b',64));
  perform public.fm_group_slack_disconnect(gid);
  perform pg_temp.denied('select public.fm_group_slack_complete($2,''T1'',''team'',''U1'',''cipher'')',gid,repeat('b',64));
  if public.fm_group_slack_token(gid) is not null or exists (select from public.fm_group_slack_connections) then
    raise exception 'disconnect failed';
  end if;
end $$;
select public.fm_group_slack_begin(md5('slack-group')::uuid, repeat('c',64));
reset role;
update public.fm_group_memberships set role = 'member'
  where group_id = md5('slack-group')::uuid and user_id = md5('slack-owner')::uuid;
set local role authenticated;
select pg_temp.denied('select public.fm_group_slack_complete($2,''T1'',''team'',''U1'',''cipher'')',
  md5('slack-group')::uuid, repeat('c',64));
rollback;
