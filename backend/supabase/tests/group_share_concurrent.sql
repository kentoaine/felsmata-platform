-- 使い捨て DB の二接続で、共有の開始と、脱退・取り外し・停止のロック待ちを両順序で確認する。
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
      if ending = 'stopped' and (select status from fm_group_groups where id = grp) <> 'stopped' then
        raise exception 'グループが停止しなかった';
      end if;
    end loop;
  end loop;
  for i in 1..3 loop perform dblink_disconnect(names[i]); end loop;
end $$;

delete from fm_private.share_policy_versions where version = 'v-race';
