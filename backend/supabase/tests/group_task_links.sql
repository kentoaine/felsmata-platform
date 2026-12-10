\set ON_ERROR_STOP on
begin;
set local timezone = 'UTC';
insert into auth.users values (md5('links-owner')::uuid), (md5('links-peer')::uuid), (md5('links-former')::uuid);

do $$ begin
  if has_function_privilege('anon', 'public.fm_group_plan_task(uuid)', 'execute') then
    raise exception 'anon が Inbox 取り込み関数を実行できる';
  end if;
  if not has_function_privilege('authenticated', 'public.fm_group_plan_task(uuid)', 'execute') then
    raise exception 'authenticated が Inbox 取り込み関数を実行できない';
  end if;
end $$;

-- 反対側から既に完了した行に書き戻したら、最終状態が同じでも検出する。
create function pg_temp.reject_done_rewrite() returns trigger language plpgsql as $$
begin
  raise exception '% の完了済みの行を再更新した', tg_table_name;
end $$;
create trigger reject_done_rewrite before update of status on public.fm_tasks for each row
  when (old.status = 'done' and new.status = 'done') execute function pg_temp.reject_done_rewrite();
create trigger reject_done_rewrite before update of status on public.fm_group_tasks for each row
  when (old.status = 'done' and new.status = 'done') execute function pg_temp.reject_done_rewrite();

set local role authenticated;
create function pg_temp.login(actor uuid) returns text language sql as $$
  select set_config('request.jwt.claim.sub', actor::text, true)
$$;
create function pg_temp.expect_denied(cmd text, a uuid, b uuid default null) returns void language plpgsql as $$
begin
  execute cmd using a, b;
  raise exception '拒否されるはずの操作が通った: %', cmd;
exception when insufficient_privilege then return;
end $$;

do $$
declare
  owner_id uuid := md5('links-owner')::uuid;
  peer_id uuid := md5('links-peer')::uuid;
  grp uuid := gen_random_uuid();
  stopped uuid := gen_random_uuid();
  task uuid; mirror uuid; peer_task uuid; peer_mirror uuid; other_type uuid; invite text;
  share text := 'select fm_group_share_task($1, $2)';
begin
  perform pg_temp.login(owner_id);
  perform fm_group_create(grp, '共有テスト');
  perform fm_group_create(stopped, '停止済み');
  update fm_group_groups set status = 'stopped' where id = stopped;
  insert into fm_tasks (title, due_at) values ('共有する1件', '2026-12-10 15:00Z') returning id into task;
  invite := fm_group_issue_invite(grp);

  perform pg_temp.login(peer_id);
  insert into fm_tasks (title) values ('もう1件') returning id into peer_task;
  perform fm_group_accept_invite(invite);
  perform pg_temp.expect_denied(share, grp, peer_task);

  perform pg_temp.login(owner_id);
  perform fm_group_approve_membership(grp, peer_id);
  perform pg_temp.expect_denied(share, grp, peer_task);
  perform pg_temp.expect_denied(share, stopped, task);
  update fm_tasks set status = 'inbox' where id = task;
  perform pg_temp.expect_denied(share, grp, task);
  update fm_tasks set status = 'done' where id = task;
  perform pg_temp.expect_denied(share, grp, task);
  update fm_tasks set status = 'open' where id = task;
  mirror := fm_group_share_task(grp, task);
  if fm_group_share_task(grp, task) is distinct from mirror
      or (select count(*) from fm_group_tasks where group_id = grp) <> 1
      or not exists (select from fm_group_task_links where fm_task_id = task and group_task_id = mirror
        and user_id = owner_id and direction = 'to_group') then raise exception '共有の再送で同じ鏡を取得できない'; end if;
  if not exists (select from fm_group_tasks where id = mirror and group_id = grp and scope = 'personal'
      and title = '共有する1件' and created_by = owner_id and due_at = date '2026-12-11') then
    raise exception '鏡の題名・作成者・東京での期限日が違う';
  end if;

  select id into strict other_type from fm_group_task_types where group_id = grp and name = '定例';
  perform pg_temp.expect_denied('update fm_group_tasks set title = ''別の題名'' where id = $1', mirror);
  perform pg_temp.expect_denied('update fm_group_tasks set type_id = $2 where id = $1', mirror, other_type);
  perform pg_temp.expect_denied('update fm_group_tasks set start_at = date ''2026-12-10'' where id = $1', mirror);
  perform pg_temp.expect_denied('update fm_group_tasks set due_at = null where id = $1', mirror);
  update fm_group_tasks set status = 'doing' where id = mirror;
  if not exists (select from fm_group_tasks where id = mirror and status = 'doing' and completed_at is null) then
    raise exception '鏡の状態を変更できない';
  end if;

  perform pg_temp.login(peer_id);
  if exists (select from fm_group_task_links where group_task_id = mirror) then raise exception '他人のリンクが見える'; end if;
  perform fm_group_unshare_task(mirror);
  if not exists (select from fm_group_tasks where id = mirror) then raise exception '他人の共有を解除できた'; end if;
  peer_mirror := fm_group_share_task(grp, peer_task);

  perform pg_temp.login(owner_id);
  perform fm_complete_task(task, '{}');
  if not exists (select from fm_group_tasks where id = mirror and status = 'done' and completed_at is not null)
      or not exists (select from fm_group_tasks where id = peer_mirror and status = 'todo') then
    raise exception '個人側の完了が対応する鏡に伝わらない';
  end if;
  update fm_tasks set status = 'open', completed_at = null where id = task;
  if not exists (select from fm_group_tasks where id = mirror and status = 'done') then
    raise exception '個人側の完了取り消しが鏡に伝わった';
  end if;
  perform fm_group_unshare_task(mirror);
  if exists (select from fm_group_task_links where fm_task_id = task)
      or exists (select from fm_group_tasks where id = mirror)
      or not exists (select from fm_tasks where id = task) then raise exception '共有解除後の行が違う'; end if;

  perform pg_temp.login(peer_id);
  insert into fm_placements (task_id, plan_date, load, placed_at, outcome)
    values (peer_task, current_date, 'normal', now(), 'pending'), (peer_task, current_date - 1, 'normal', now(), 'missed');
  update fm_group_tasks set status = 'done' where id = peer_mirror;
  if not exists (select from fm_tasks where id = peer_task and status = 'done' and completed_at is not null)
      or not exists (select from fm_placements where task_id = peer_task and outcome = 'dropped')
      or not exists (select from fm_placements where task_id = peer_task and outcome = 'missed') then
    raise exception '鏡の完了が個人タスクと配置に反映されない';
  end if;
  update fm_group_tasks set status = 'todo' where id = peer_mirror;
  if not exists (select from fm_tasks where id = peer_task and status = 'done') then
    raise exception '鏡の完了取り消しが個人側に伝わった';
  end if;
  delete from fm_tasks where id = peer_task;
  if exists (select from fm_group_tasks where id = peer_mirror)
      or exists (select from fm_group_task_links where fm_task_id = peer_task) then raise exception '個人タスク削除後に鏡が残った'; end if;
end $$;
do $$
declare
  owner_id uuid := md5('links-owner')::uuid;
  peer_id uuid := md5('links-peer')::uuid;
  grp uuid := gen_random_uuid();
  dated uuid; undated uuid; personal uuid; inbox_id uuid; other_id uuid; invite text;
  former_id uuid := md5('links-former')::uuid;
  plan text := 'select fm_group_plan_task($1)';
begin
  perform pg_temp.login(owner_id);
  perform fm_group_create(grp, 'Inbox のテスト');
  invite := fm_group_issue_invite(grp);
  perform pg_temp.login(peer_id);
  perform fm_group_accept_invite(invite);
  perform pg_temp.login(owner_id);
  perform fm_group_approve_membership(grp, peer_id);
  insert into fm_group_tasks (group_id, scope, title, due_at) values (grp, 'team', '資料を読む', date '2026-12-11')
    returning id into dated;
  insert into fm_group_tasks (group_id, scope, title) values (grp, 'team', '日程を決める') returning id into undated;
  insert into fm_group_tasks (group_id, scope, title) values (grp, 'personal', '個人用') returning id into personal;
  perform pg_temp.expect_denied(plan, personal);
  perform fm_group_assign_task(grp, dated, peer_id);
  perform fm_group_assign_task(grp, undated, peer_id);
  perform pg_temp.expect_denied(plan, dated);
  perform fm_group_assign_task(grp, dated, owner_id);

  -- 通常の脱退で消える担当をテスト用に残し、取り込み関数自身の在籍確認を検査する。
  reset role;
  insert into fm_group_memberships (group_id, user_id, role, status) values (grp, former_id, 'member', 'active');
  perform fm_group_assign_task(grp, dated, former_id);
  update fm_group_task_assignments set team_group_id = null where task_id = dated and user_id = former_id;
  perform pg_temp.login(former_id);
  perform fm_group_set_membership(grp, former_id, 'left');
  if not exists (select from fm_group_task_assignments where task_id = dated and user_id = former_id) then
    raise exception '脱退後の担当行がテストに用意されていない';
  end if;
  set local role authenticated;
  perform pg_temp.expect_denied(plan, dated);

  perform pg_temp.login(peer_id);
  if exists (select from fm_tasks where source = 'team') then raise exception '担当の割り当てだけで取り込まれた'; end if;
  inbox_id := fm_group_plan_task(dated);
  if not exists (select from pg_locks where pid = pg_backend_pid() and locktype = 'advisory' and granted
      and mode = 'ExclusiveLock' and objsubid = 1
      and ((classid::bigint << 32) | objid::bigint) = hashtextextended('fm_group_plan_task:' || peer_id::text, 0)) then
    raise exception '取り込み後に本人の advisory lock が残っていない';
  end if;
  if not exists (select from fm_tasks i join fm_group_tasks g on g.id = dated
      where i.id = inbox_id and (i.due_at at time zone 'Asia/Tokyo')::date = g.due_at
        and i.due_at = timestamptz '2026-12-11 14:59Z'
        and i.due_at > timestamptz '2026-12-11 12:00+09' and i.due_at <= timestamptz '2026-12-12 00:00+09') then
    raise exception '取り込んだ期限の東京日付または期限切れの境界が違う';
  end if;
  if fm_group_plan_task(dated) is distinct from inbox_id
      or (select count(*) from fm_tasks where source = 'team') <> 1
      or not exists (select from fm_tasks where id = inbox_id and user_id = peer_id and title = '資料を読む'
        and status = 'inbox' and source = 'team')
      or (select count(*) from fm_task_steps where task_id = inbox_id and user_id = peer_id and title = '資料を読む') <> 1
      or not exists (select from fm_group_task_links where fm_task_id = inbox_id and group_task_id = dated
        and user_id = peer_id and direction = 'to_felsmata') then raise exception '取り込み内容または再送結果が違う'; end if;

  perform pg_temp.login(owner_id);
  if exists (select from fm_tasks where source = 'team') then raise exception '別の担当にも取り込まれた'; end if;
  update fm_group_tasks set status = 'done' where id = dated;
  begin
    perform fm_group_plan_task(dated);
    raise exception '完了済みを新規に取り込めた';
  exception when invalid_parameter_value then null;
  end;
  perform pg_temp.login(peer_id);
  if not exists (select from fm_tasks where id = inbox_id and status = 'done') then raise exception 'グループ側の完了が伝わらない'; end if;

  insert into fm_tasks (title, source) select '取り込み済み', 'team' from generate_series(1, 18);
  insert into fm_tasks (title, source, created_at) values ('昨日以前', 'team', now() - interval '25 hours'), ('別の出どころ', 'mcp', now());
  other_id := fm_group_plan_task(undated);
  if fm_group_plan_task(undated) is distinct from other_id
      or not exists (select from fm_tasks where id = other_id and due_at is null) then raise exception '20件目の再送または期限なしの取り込みに失敗'; end if;
  perform fm_complete_task(other_id, '{}');
  if not exists (select from fm_group_tasks where id = undated and status = 'done') then raise exception '個人側の完了が伝わらない'; end if;

  delete from fm_group_task_assignments where task_id = undated and user_id = peer_id;
  perform pg_temp.expect_denied(plan, undated);
  if exists (select from fm_group_task_links where group_task_id = undated)
      or not exists (select from fm_tasks where id = other_id) then raise exception '担当解除後のリンクまたは個人タスクが違う'; end if;
  insert into fm_group_tasks (group_id, scope, title) values (grp, 'team', '上限超過') returning id into undated;
  perform fm_group_assign_task(grp, undated, peer_id);
  begin
    perform fm_group_plan_task(undated);
    raise exception '21件目を取り込めた';
  exception when program_limit_exceeded then null;
  end;
  perform pg_temp.login(owner_id);
  update fm_group_groups set status = 'stopped' where id = grp;
  perform pg_temp.login(peer_id);
  perform pg_temp.expect_denied(plan, dated);
end $$;
-- 2026-12-10 本人決定: 担当が2人いるチームタスクは、1人が自分の Inbox 側を完了すると全員の個人タスクが完了になる。
do $$
declare
  owner_id uuid := md5('links-owner')::uuid;
  peer_id uuid := md5('links-former')::uuid;
  grp uuid := gen_random_uuid();
  shared uuid; owner_inbox uuid; peer_inbox uuid; invite text;
begin
  perform pg_temp.login(owner_id);
  perform fm_group_create(grp, '担当2人のテスト');
  invite := fm_group_issue_invite(grp);
  perform pg_temp.login(peer_id);
  perform fm_group_accept_invite(invite);
  perform pg_temp.login(owner_id);
  perform fm_group_approve_membership(grp, peer_id);
  insert into fm_group_tasks (group_id, scope, title) values (grp, 'team', '2人で進める') returning id into shared;
  perform fm_group_assign_task(grp, shared, owner_id);
  perform fm_group_assign_task(grp, shared, peer_id);
  owner_inbox := fm_group_plan_task(shared);
  perform pg_temp.login(peer_id);
  peer_inbox := fm_group_plan_task(shared);
  insert into fm_placements (task_id, plan_date, load, placed_at, outcome)
    values (peer_inbox, current_date, 'normal', now(), 'pending'), (peer_inbox, current_date - 1, 'normal', now(), 'missed');

  perform pg_temp.login(owner_id);
  perform fm_complete_task(owner_inbox, '{}');
  if not exists (select from fm_group_tasks where id = shared and status = 'done') then
    raise exception '担当の完了がグループのタスクに伝わらない';
  end if;
  perform pg_temp.login(peer_id);
  if not exists (select from fm_tasks where id = peer_inbox and status = 'done' and completed_at is not null)
      or not exists (select from fm_placements where task_id = peer_inbox and outcome = 'dropped')
      or not exists (select from fm_placements where task_id = peer_inbox and outcome = 'missed')
      or exists (select from fm_placements where task_id = peer_inbox and outcome = 'pending') then
    raise exception '1人の完了がもう1人の個人タスクと配置に伝わらない';
  end if;
end $$;
reset role;

do $$ begin
  if has_table_privilege('anon', 'fm_group_task_links', 'select,insert,update,delete,truncate')
      or has_table_privilege('authenticated', 'fm_group_task_links', 'insert,update,delete,truncate')
      or has_function_privilege('anon', 'fm_group_share_task(uuid,uuid)', 'execute')
      or has_function_privilege('anon', 'fm_group_unshare_task(uuid)', 'execute') then
    raise exception 'リンクの表または関数の権限が広すぎる';
  end if;
end $$;
rollback;
