#!/bin/sh
set -eu
work=$1
migration=$2
export PGHOST="$work" PGUSER=postgres PGDATABASE=postgres
db() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }

expect_rollback() {
  name=$1
  state=$2
  db -c "create database $name template postgres"
  db -d "$name" -c "insert into auth.users values (md5('other-owner')::uuid); $3" \
    -c 'create table original_sessions as table public.fm_focus_sessions'
  if db -d "$name" -U fm_migrator -v VERBOSITY=sqlstate -f "$migration" >"$work/$name.log" 2>&1; then
    echo "$name の不整合を検出せずに移行した" >&2
    exit 1
  fi
  if ! grep -Eq "ERROR:[[:space:]]+$state$" "$work/$name.log"; then
    cat "$work/$name.log" >&2
    exit 1
  fi
  db -d "$name" <<'SQL'
do $$ begin
  if exists (select from public.fm_task_nodes)
    or exists (table original_sessions except table public.fm_focus_sessions)
    or exists (table public.fm_focus_sessions except table original_sessions)
    or to_regprocedure('fm_private.sync_task_tree()') is not null
    or exists (select from pg_trigger where tgname in ('fm_guard_task_node','fm_mirror_steps','fm_snapshot_task_focus'))
    or has_table_privilege('authenticated', 'public.fm_task_nodes', 'insert,update,delete')
    then raise exception '% で移行の一部が残った', current_database(); end if;
end $$;
SQL
}

expect_rollback step_owner 23514 \
  "update public.fm_task_steps set user_id = md5('other-owner')::uuid where id = md5('a')::uuid"
expect_rollback phase_owner 23514 \
  "update public.fm_task_phases set user_id = md5('other-owner')::uuid where id = md5('first')::uuid"
expect_rollback id_collision 23514 \
  "update public.fm_task_phases set id = md5('a')::uuid where id = md5('skipped')::uuid"
expect_rollback other_task_phase 23503 \
  "update public.fm_task_steps set phase_id = md5('first')::uuid where id = md5('d')::uuid"
expect_rollback focus_owner 23514 \
  "update public.fm_focus_sessions set user_id = md5('other-owner')::uuid where step_id is null"
expect_rollback focus_step_owner 23514 \
  "insert into public.fm_tasks (id, user_id, title)
     values (md5('other-task')::uuid, md5('other-owner')::uuid, '別のタスク');
   insert into public.fm_task_steps (id, task_id, user_id, title)
     values (md5('other-step')::uuid, md5('other-task')::uuid, md5('other-owner')::uuid, '別の一歩');
   update public.fm_focus_sessions set step_id = md5('other-step')::uuid where step_id is null"
echo 'task tree rollback ok'
