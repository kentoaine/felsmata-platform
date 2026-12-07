\set ON_ERROR_STOP on
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into public.fm_tasks (title) values ('A のタスク');
insert into public.fm_task_steps (task_id, title) select id, '最初の25分' from public.fm_tasks;
insert into public.fm_condition_daily (day, score, level) values ('2026-12-07', 62, 'steady');
insert into public.fm_mcp_keys (label, key_hash) values ('test', encode(extensions.digest('key-a', 'sha256'), 'hex'));

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$
begin
  if (select count(*) from public.fm_tasks) <> 0 then raise exception 'B に A のタスクが見えている'; end if;
  if (select count(*) from public.fm_mcp_keys) <> 0 then raise exception 'B に A の接続キーが見えている'; end if;
  begin
    insert into public.fm_tasks (user_id, title) values ('00000000-0000-0000-0000-00000000000a', '他人として書く');
    raise exception 'B が A として書けてしまった';
  exception when insufficient_privilege then null;
  end;
  update public.fm_tasks set title = '書き換え';
  if found then raise exception 'B が A のタスクを更新できた'; end if;
end
$$;

reset role;
set role anon;
do $$
declare
  v jsonb;
begin
  begin
    perform count(*) from public.fm_tasks;
    raise exception 'anon がテーブルを読めた';
  exception when insufficient_privilege then null;
  end;
  v := public.fm_mcp_tasks('key-a');
  if jsonb_array_length(v) <> 1 or v -> 0 -> 'steps' -> 0 ->> 'minutes' <> '25' then raise exception 'MCP のタスクが違う: %', v; end if;
  if public.fm_mcp_condition('key-a') ->> 'level' <> 'steady' then raise exception 'MCP の段階が違う'; end if;
  if public.fm_mcp_condition('key-a') ? 'score' then raise exception 'MCP にスコアの数値が出ている'; end if;
  begin
    perform public.fm_mcp_tasks('wrong');
    raise exception '間違ったキーが通った';
  exception when invalid_authorization_specification then null;
  end;
  perform public.fm_mcp_add_task('key-a', '外部 AI から');
end
$$;
reset role;
do $$
begin
  if (select count(*) from public.fm_tasks where status = 'inbox' and source = 'mcp') <> 1 then raise exception 'MCP の追加が Inbox に入っていない'; end if;
end
$$;
select 'rls ok' as result;
