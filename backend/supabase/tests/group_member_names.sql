\set ON_ERROR_STOP on
begin;
insert into auth.users select md5('name-' || actor)::uuid from unnest(array['owner','member','pending','outsider']) actor;
insert into public.fm_profiles (user_id, onboarded_at)
  select md5('name-' || actor)::uuid, now() from unnest(array['member','pending']) actor;
set local role authenticated;
create function pg_temp.login(person uuid) returns text language sql as
$$ select set_config('request.jwt.claim.sub', person::text, true) $$;

create function pg_temp.expect(cmd text, wanted int, ids uuid[] default '{}', errors text[] default '{}', input text default null)
returns void language plpgsql as $$
declare actual int;
begin
  begin
    execute cmd using ids[1], ids[2], ids[3], input;
    get diagnostics actual = row_count;
  exception when others then
    if wanted <> 0 or not (sqlstate = any(errors)) then raise; end if;
    return;
  end;
  if actual <> wanted then raise exception '%: 期待 % 件、結果 % 件', cmd, wanted, actual; end if;
end $$;

do $$
declare
  owner_id uuid := md5('name-owner')::uuid; member_id uuid := md5('name-member')::uuid;
  pending_id uuid := md5('name-pending')::uuid; outsider uuid := md5('name-outsider')::uuid;
  grp uuid := gen_random_uuid(); token text;
  denied text[] := array['42501']; invalid text[] := array['23514'];
  set_name text := 'select fm_group_set_display_name($1,$4)';
  name_of text := 'select 1 from fm_group_memberships where group_id=$1 and user_id=$2 and display_name is not distinct from $4';
begin
  perform pg_temp.login(owner_id);
  perform fm_group_create(grp, '表示名');
  reset role;
  token := fm_group_issue_invite(grp);
  set local role authenticated;
  perform pg_temp.login(member_id);
  perform fm_group_accept_invite(token);
  perform pg_temp.login(owner_id);
  perform fm_group_set_join_approval(grp, 'required');
  reset role;
  token := fm_group_issue_invite(grp);
  set local role authenticated;
  perform pg_temp.login(pending_id);
  if fm_group_accept_invite(token) <> 'pending' then raise exception '承認待ちで参加すること'; end if;

  -- 参加しただけでは名前は無い。本人が入れた名前だけが入り、前後の空白は落とす。
  perform pg_temp.login(member_id);
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', null);
  perform pg_temp.expect(set_name, 1, array[grp], '{}', '  さくら  ');
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', 'さくら');
  -- 20字まで。21字、改行などの制御文字は拒む。空白だけは名前を消す。
  perform pg_temp.expect(set_name, 1, array[grp], '{}', repeat('名', 20));
  perform pg_temp.expect(set_name, 0, array[grp], invalid, repeat('名', 21));
  perform pg_temp.expect(set_name, 0, array[grp], invalid, E'さく\nら');
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', repeat('名', 20));
  perform pg_temp.expect(set_name, 1, array[grp], '{}', '   ');
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', null);
  perform pg_temp.expect(set_name, 1, array[grp], '{}', 'さくら');

  -- 他人の名前は直接も関数でも変えられない。所属の無い人は付けられない。
  perform pg_temp.expect('update fm_group_memberships set display_name=''x'' where group_id=$1', 0, array[grp], denied);
  perform pg_temp.login(owner_id);
  perform pg_temp.expect('update fm_group_memberships set display_name=''x'' where user_id=$2', 0, array[grp, member_id], denied);
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', 'さくら');
  perform pg_temp.login(outsider);
  perform pg_temp.expect(set_name, 0, array[grp], denied, 'よそ');

  -- 承認待ちの人も名前を付けられ、owner には見え、参加中の member には行ごと見えない。
  perform pg_temp.login(pending_id);
  perform pg_temp.expect(set_name, 1, array[grp], '{}', 'もみじ');
  perform pg_temp.login(owner_id);
  perform pg_temp.expect(name_of, 1, array[grp, pending_id], '{}', 'もみじ');
  perform pg_temp.login(member_id);
  perform pg_temp.expect('select display_name from fm_group_memberships where user_id=$2', 0, array[grp, pending_id]);
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', 'さくら');

  -- 抜けたら名前を消し、もう一度参加しても前の名前は戻らない。
  perform fm_group_set_membership(grp, member_id, 'left');
  perform pg_temp.expect(set_name, 0, array[grp], denied, 'また');
  perform pg_temp.login(owner_id);
  reset role;
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', null);
  token := fm_group_issue_invite(grp);
  update fm_group_groups set join_approval = 'none' where id = grp;
  set local role authenticated;
  perform pg_temp.login(member_id);
  perform fm_group_accept_invite(token);
  perform pg_temp.expect(name_of, 1, array[grp, member_id], '{}', null);

  -- 外された人も名前が消える。止まったグループでは付けられない。
  perform pg_temp.login(owner_id);
  perform fm_group_set_membership(grp, pending_id, 'removed');
  reset role;
  perform pg_temp.expect(name_of, 1, array[grp, pending_id], '{}', null);
  update fm_group_groups set status = 'stopped' where id = grp;
  set local role authenticated;
  perform pg_temp.login(member_id);
  perform pg_temp.expect(set_name, 0, array[grp], denied, 'とまる');
end $$;
rollback;
