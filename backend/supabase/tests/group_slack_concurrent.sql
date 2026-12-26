-- 使い捨て DB の二接続で、同じワークスペースの解除が別グループの解除・導入・無効化と直列になることを両順序で確認する。
-- 解除は、その時点でほかに有効な接続がなければ「最後の1件」（true）を返す。
create extension if not exists dblink;
insert into auth.users select md5(actor)::uuid from unnest(array['slack-race-a','slack-race-b']) actor;

do $$
declare
  conn text := format('host=%L port=%s dbname=%L user=%L', current_setting('unix_socket_directories'),
    current_setting('port'), current_database(), session_user);
  names text[] := array['slack_a', 'slack_b'];
  users uuid[] := array[md5('slack-race-a')::uuid, md5('slack-race-b')::uuid];
  pids int[]; groups uuid[]; hashes text[]; results boolean[]; workspace text;
  first_actor int; second_actor int; deadline timestamptz;
  provider_name text; bot_user text; cipher text;
  disable_query text; disconnect_query text; disconnected_last boolean;
begin
  for i in 1..2 loop
    perform dblink_connect(names[i], conn);
    pids[i] := (select pid from dblink(names[i], 'select pg_backend_pid()') as s(pid int));
    perform dblink_exec(names[i], format('set role authenticated; set statement_timeout = ''15s'';
      set request.jwt.claim.sub = %L', users[i]));
  end loop;

  -- 2つのグループを同じワークスペースにつなぎ、同時に解除する。
  foreach provider_name in array array['slack','discord'] loop
    bot_user := case when provider_name = 'slack' then 'U1' end;
    cipher := case when provider_name = 'slack' then 'cipher' end;
    for order_first in 1..2 loop
      first_actor := order_first;
      second_actor := 3 - order_first;
      workspace := case when provider_name = 'slack' then 'TRACE-DISCONNECT-' else '123456' end || order_first;
      for i in 1..2 loop
        groups[i] := gen_random_uuid();
        hashes[i] := encode(sha256(convert_to(groups[i]::text, 'UTF8')), 'hex');
        perform * from dblink(names[i], format('select fm_group_create(%L,''同時解除'')', groups[i])) as s(v text);
        perform * from dblink(names[i], format('select fm_group_connector_begin(%L,%L,%L)', groups[i], provider_name, hashes[i])) as s(v text);
        perform dblink_exec(names[i], 'begin; set local role service_role');
        perform * from dblink(names[i], format('select fm_group_connector_complete(%L,%L,%L,%L,''race'',%L,%L,null)',
          provider_name, users[i], hashes[i], workspace, bot_user, cipher)) as s(v text);
        perform dblink_exec(names[i], 'commit');
      end loop;
      perform dblink_exec(names[first_actor], 'begin');
      results[first_actor] := (select v from dblink(names[first_actor], format('select fm_group_connector_disconnect(%L,%L,%s)',
        groups[first_actor], provider_name, (select revision from fm_group_connector_connections
          where group_id = groups[first_actor] and provider = provider_name))) as s(v boolean));
      perform dblink_send_query(names[second_actor], format('select fm_group_connector_disconnect(%L,%L,%s)',
        groups[second_actor], provider_name, (select revision from fm_group_connector_connections
          where group_id = groups[second_actor] and provider = provider_name)));
      deadline := clock_timestamp() + interval '10 seconds';
      while not (pids[first_actor] = any(pg_blocking_pids(pids[second_actor]))) loop
        if clock_timestamp() > deadline then raise exception '同じワークスペースの解除がロックを待たなかった'; end if;
        perform pg_sleep(0.01);
      end loop;
      perform dblink_exec(names[first_actor], 'commit');
      results[second_actor] := (select v from dblink_get_result(names[second_actor]) as s(v boolean));
      perform * from dblink_get_result(names[second_actor]) as s(v boolean);
      if results[first_actor] or not results[second_actor] then
        raise exception '同時の解除（%番目が先）で、失効させてよい答えがちょうど1つにならない: %', order_first, results;
      end if;
      if exists (select from fm_group_connector_connections where provider = provider_name and workspace_id = workspace) then
        raise exception '同時の解除（%番目が先）で接続が残った', order_first;
      end if;
    end loop;
  end loop;

  -- 1つ目のグループの解除と、2つ目のグループの導入が同じワークスペースで重なる。
  -- 導入が先に確定すれば解除は false（ほかに有効な接続がある）、解除が先なら true。導入はどちらの順でも成功する。
  for order_first in 1..2 loop
    first_actor := order_first;
    second_actor := 3 - order_first;
    workspace := 'TRACE-COMPLETE-' || order_first;
    for i in 1..2 loop
      groups[i] := gen_random_uuid();
      hashes[i] := encode(sha256(convert_to(groups[i]::text, 'UTF8')), 'hex');
      perform * from dblink(names[i], format('select fm_group_create(%L,''導入と解除'')', groups[i])) as s(v text);
      perform * from dblink(names[i], format('select fm_group_connector_begin(%L,''slack'',%L)', groups[i], hashes[i])) as s(v text);
    end loop;
    perform dblink_exec(names[1], 'begin; set local role service_role');
    perform * from dblink(names[1], format('select fm_group_connector_complete(''slack'',%L,%L,%L,''race'',''U1'',''cipher'',null)',
      users[1], hashes[1], workspace)) as s(v text);
    perform dblink_exec(names[1], 'commit');
    perform dblink_exec(names[1], 'begin');
    perform dblink_exec(names[2], 'begin; set local role service_role');
    if first_actor = 1 then
      results[1] := (select v from dblink(names[1], format('select fm_group_connector_disconnect(%L,''slack'',null)', groups[1])) as s(v boolean));
      perform dblink_send_query(names[2], format('select fm_group_connector_complete(''slack'',%L,%L,%L,''race'',''U1'',''cipher'',null)',
        users[2], hashes[2], workspace));
    else
      perform * from dblink(names[2], format('select fm_group_connector_complete(''slack'',%L,%L,%L,''race'',''U1'',''cipher'',null)',
        users[2], hashes[2], workspace)) as s(v text);
      perform dblink_send_query(names[1], format('select fm_group_connector_disconnect(%L,''slack'',null)', groups[1]));
    end if;
    deadline := clock_timestamp() + interval '10 seconds';
    while not (pids[first_actor] = any(pg_blocking_pids(pids[second_actor]))) loop
      if clock_timestamp() > deadline then raise exception '同じワークスペースの導入と解除がロックを待たなかった'; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec(names[first_actor], 'commit');
    if first_actor = 1 then
      perform * from dblink_get_result(names[2]) as s(v text);
      perform * from dblink_get_result(names[2]) as s(v text);
    else
      results[1] := (select v from dblink_get_result(names[1]) as s(v boolean));
      perform * from dblink_get_result(names[1]) as s(v boolean);
    end if;
    perform dblink_exec(names[second_actor], 'commit');
    if results[1] is distinct from (first_actor = 1) then
      raise exception '導入と解除（%番目が先）で、解除の答えが確定の順と合わない: %', order_first, results[1];
    end if;
    if (select array_agg(group_id) from fm_group_connector_connections where workspace_id = workspace)
        is distinct from array[groups[2]] then
      raise exception '導入と解除（%番目が先）の後の接続が不正', order_first;
    end if;
  end loop;

  -- G1 の無効化と G2 の解除は、同じワークスペースのロックを両順序で待つ。
  -- 無効化が先なら G2 は最後の有効な接続（true）。解除が先なら、まだ G1 が有効なので false。
  for order_first in 1..2 loop
    first_actor := order_first;
    second_actor := 3 - order_first;
    workspace := 'TRACE-DISABLE-' || order_first;
    for i in 1..2 loop
      groups[i] := gen_random_uuid();
      hashes[i] := encode(sha256(convert_to(groups[i]::text, 'UTF8')), 'hex');
      perform * from dblink(names[i], format('select fm_group_create(%L,''無効化と解除'')', groups[i])) as s(v text);
      perform * from dblink(names[i], format('select fm_group_connector_begin(%L,''slack'',%L)', groups[i], hashes[i])) as s(v text);
      perform dblink_exec(names[i], 'begin; set local role service_role');
      perform * from dblink(names[i], format('select fm_group_connector_complete(''slack'',%L,%L,%L,''race'',''U1'',''cipher'',null)',
        users[i], hashes[i], workspace)) as s(v text);
      perform dblink_exec(names[i], 'commit');
    end loop;
    disable_query := format('select fm_group_connector_disable(%L,''slack'',%s)', groups[1],
      (select revision from fm_group_connector_connections where group_id = groups[1]));
    disconnect_query := format('select fm_group_connector_disconnect(%L,''slack'',%s)', groups[2],
      (select revision from fm_group_connector_connections where group_id = groups[2]));
    perform dblink_exec(names[1], 'begin; set local role service_role');
    perform dblink_exec(names[2], 'begin');
    if first_actor = 1 then
      perform * from dblink(names[1], disable_query) as s(v text);
      perform dblink_send_query(names[2], disconnect_query);
    else
      disconnected_last := (select v from dblink(names[2], disconnect_query) as s(v boolean));
      perform dblink_send_query(names[1], disable_query);
    end if;
    deadline := clock_timestamp() + interval '10 seconds';
    while not (pids[first_actor] = any(pg_blocking_pids(pids[second_actor]))) loop
      if clock_timestamp() > deadline then raise exception '同じワークスペースの無効化と解除がロックを待たなかった'; end if;
      perform pg_sleep(0.01);
    end loop;
    perform dblink_exec(names[first_actor], 'commit');
    if first_actor = 1 then
      disconnected_last := (select v from dblink_get_result(names[2]) as s(v boolean));
    else
      perform * from dblink_get_result(names[1]) as s(v text);
    end if;
    perform * from dblink_get_result(names[second_actor]) as s(v text);
    perform dblink_exec(names[second_actor], 'commit');
    if disconnected_last is distinct from (first_actor = 1) then
      raise exception '無効化と解除（G% が先）で、解除の答えが確定の順と合わない: %', first_actor, disconnected_last;
    end if;
    if not exists (select from fm_group_connector_connections
        where workspace_id = workspace and group_id = groups[1] and disabled_at is not null) then
      raise exception '無効化と解除（G% が先）の後、G1 の無効な接続が見つからない', first_actor;
    end if;
    if exists (select from fm_group_connector_connections where workspace_id = workspace and disabled_at is null) then
      raise exception '無効化と解除（G% が先）の後、有効な接続が残った', first_actor;
    end if;
  end loop;
  for i in 1..2 loop perform dblink_disconnect(names[i]); end loop;
end $$;

\ir group_slack_actions_concurrent.sql
