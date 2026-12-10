-- 使い捨て DB の二接続で、共有の開始と、脱退・取り外し・停止・版の取り下げのロック待ちを両順序で確認する。
-- どちらが先に確定しても、範囲の行は残らない。
create extension if not exists dblink;
insert into auth.users select md5(actor)::uuid from unnest(array['share-race-owner','share-race-member']) actor;
insert into fm_profiles (user_id, onboarded_at) values (md5('share-race-member')::uuid, now());
insert into fm_private.share_policy_versions values ('v-race', now());

do $$
declare
  owner_id uuid := md5('share-race-owner')::uuid;
  member_id uuid := md5('share-race-member')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  names text[] := array['owner', 'member', 'member_b'];
  users uuid[] := array[owner_id, member_id, member_id];
  ends text[] := array['left', 'removed', 'stopped'];
  pids int[]; grp uuid; token text; ending text; order_first int;
  conns int[]; actions text[]; first_actor int; second_actor int; deadline timestamptz;
begin
  for i in 1..3 loop
    perform dblink_connect(names[i], conn);
    pids[i] := (select pid from dblink(names[i], 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec(names[i], format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', users[i]));
  end loop;
  foreach ending in array ends loop
    for order_first in 1..2 loop
      grp := gen_random_uuid();
      perform * from dblink('owner', format('select fm_group_create(%L,''同時共有'')', grp)) as s(v text);
      perform dblink_exec('owner', 'begin; set local role postgres');
      token := (select t from dblink('owner', format('select fm_group_issue_invite(%L)', grp)) as s(t text));
      perform dblink_exec('owner', 'set local role authenticated; commit');
      perform * from dblink('member', format('select fm_group_accept_invite(p_token => %L)', token)) as s(v text);
      perform * from dblink('owner', format('select fm_group_approve_membership(%L,%L)', grp, member_id)) as s(v text);

      conns := array[2, case ending when 'left' then 3 else 1 end];
      actions := array[format('select fm_group_set_share(%L,''axes'',''v-race'')', grp),
        case ending
          when 'left' then format('select fm_group_set_membership(%L,%L,''left'')', grp, member_id)
          when 'removed' then format('select fm_group_set_membership(%L,%L,''removed'')', grp, member_id)
          else format('update fm_group_groups set status=''stopped'' where id=%L', grp) end];
      first_actor := order_first;
      second_actor := 3 - order_first;
      perform dblink_exec(names[conns[first_actor]], 'begin');
      perform * from dblink(names[conns[first_actor]], actions[first_actor]) as s(v text);
      perform dblink_send_query(names[conns[second_actor]], actions[second_actor]);
      deadline := clock_timestamp() + interval '10 seconds';
      while not (pids[conns[first_actor]] = any(pg_blocking_pids(pids[conns[second_actor]]))) loop
        if clock_timestamp() > deadline then raise exception '%: 後の操作がロックを待たなかった', ending; end if;
        perform pg_sleep(0.01);
      end loop;
      perform dblink_exec(names[conns[first_actor]], 'commit');
      perform * from dblink_get_result(names[conns[second_actor]], false) as s(v text);
      if (dblink_error_message(names[conns[second_actor]]) = 'OK') <> (second_actor = 2) then
        raise exception '%（%番目が先）: 後の操作の成否が違う', ending, order_first;
      end if;
      perform * from dblink_get_result(names[conns[second_actor]], false) as s(v text);
      if exists (select from fm_group_share_preferences where group_id = grp) then
        raise exception '%（%番目が先）: 同時実行の後に範囲の行が残った', ending, order_first;
      end if;
      if ending <> 'stopped' and (select status from fm_group_memberships where group_id = grp and user_id = member_id)
          is distinct from ending then raise exception '%: 所属が外れなかった', ending; end if;
      if ending = 'stopped' and (select status from fm_group_groups where id = grp) is distinct from 'stopped' then
        raise exception 'グループが停止しなかった';
      end if;
    end loop;
  end loop;
  for i in 1..3 loop perform dblink_disconnect(names[i]); end loop;
end $$;

delete from fm_private.share_policy_versions where version = 'v-race';

-- 版の取り下げ（承認済みの表からの削除）と共有の開始を、両順序で確認する。
-- 共有が先なら取り下げは待ってから消し、残った範囲は読み出しで非公開になる。取り下げが先なら共有は FMC01 で断る。
do $$
declare
  owner_id uuid := md5('share-race-owner')::uuid;
  member_id uuid := md5('share-race-member')::uuid;
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  member_pid int; admin_pid int; grp uuid; token text; share_first boolean; deadline timestamptz;
  share_sql text; withdraw_sql text := 'delete from fm_private.share_policy_versions where version = ''v-withdraw''';
begin
  perform dblink_connect('w_owner', conn);
  perform dblink_connect('w_member', conn);
  perform dblink_connect('w_admin', conn);
  member_pid := (select pid from dblink('w_member', 'select pg_backend_pid()') as s(pid int));
  admin_pid := (select pid from dblink('w_admin', 'select pg_backend_pid()') as s(pid int));
  perform dblink_exec('w_owner', format('set role authenticated; set request.jwt.claim.sub = %L', owner_id));
  perform dblink_exec('w_member', format('set role authenticated; set statement_timeout = ''15s'';
    set request.jwt.claim.sub = %L', member_id));
  perform dblink_exec('w_admin', 'set statement_timeout = ''15s''');
  foreach share_first in array array[true, false] loop
    perform dblink_exec('w_admin', 'insert into fm_private.share_policy_versions values (''v-withdraw'', now())');
    grp := gen_random_uuid();
    perform * from dblink('w_owner', format('select fm_group_create(%L,''同時取り下げ'')', grp)) as s(v text);
    perform dblink_exec('w_owner', 'begin; set local role postgres');
    token := (select t from dblink('w_owner', format('select fm_group_issue_invite(%L)', grp)) as s(t text));
    perform dblink_exec('w_owner', 'set local role authenticated; commit');
    perform * from dblink('w_member', format('select fm_group_accept_invite(p_token => %L)', token)) as s(v text);
    perform * from dblink('w_owner', format('select fm_group_approve_membership(%L,%L)', grp, member_id)) as s(v text);
    share_sql := format('select fm_group_set_share(%L,''axes'',''v-withdraw'')', grp);

    if share_first then
      perform dblink_exec('w_member', 'begin');
      perform * from dblink('w_member', share_sql) as s(v text);
      perform dblink_send_query('w_admin', withdraw_sql);
      deadline := clock_timestamp() + interval '10 seconds';
      while not (member_pid = any(pg_blocking_pids(admin_pid))) loop
        if clock_timestamp() > deadline then raise exception '共有が先: 取り下げがロックを待たなかった'; end if;
        perform pg_sleep(0.01);
      end loop;
      perform dblink_exec('w_member', 'commit');
      perform * from dblink_get_result('w_admin', false) as s(v text);
      if dblink_error_message('w_admin') <> 'OK' then raise exception '共有が先: 取り下げが失敗した'; end if;
      perform * from dblink_get_result('w_admin', false) as s(v text);
      if not exists (select from fm_group_share_preferences where group_id = grp and policy_version = 'v-withdraw') then
        raise exception '共有が先: 範囲の行が無い';
      end if;
      if (select state from dblink('w_owner', format('select state from fm_group_condition_shares(%L) where user_id = %L',
          grp, member_id)) as s(state text)) is distinct from 'hidden' then
        raise exception '共有が先: 取り下げた版の共有が見えた';
      end if;
    else
      perform dblink_exec('w_admin', 'begin');
      perform dblink_exec('w_admin', withdraw_sql);
      perform dblink_send_query('w_member', share_sql);
      deadline := clock_timestamp() + interval '10 seconds';
      while not (admin_pid = any(pg_blocking_pids(member_pid))) loop
        if clock_timestamp() > deadline then raise exception '取り下げが先: 共有の開始がロックを待たなかった'; end if;
        perform pg_sleep(0.01);
      end loop;
      perform dblink_exec('w_admin', 'commit');
      perform * from dblink_get_result('w_member', false) as s(v text);
      if dblink_error_message('w_member') not like '%consent version not approved%' then
        raise exception '取り下げが先: 共有の開始が FMC01 で断られなかった（%）', dblink_error_message('w_member');
      end if;
      perform * from dblink_get_result('w_member', false) as s(v text);
      if exists (select from fm_group_share_preferences where group_id = grp) then
        raise exception '取り下げが先: 取り下げた版で範囲の行ができた';
      end if;
    end if;
    if exists (select from fm_private.share_policy_versions where version = 'v-withdraw') then
      raise exception '版が取り下げられていない';
    end if;
  end loop;
  perform dblink_disconnect('w_owner');
  perform dblink_disconnect('w_member');
  perform dblink_disconnect('w_admin');
end $$;
