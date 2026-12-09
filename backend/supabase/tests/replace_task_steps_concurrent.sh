#!/bin/sh
set -eu
work=$1
export PGHOST="$work" PGUSER=postgres PGDATABASE=postgres PGOPTIONS='-c statement_timeout=20s'
db() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }

s1_pid=
s2_pid=
cleanup() {
  status=$?
  set +e
  if [ "$status" -ne 0 ]; then
    for session in s1 s2; do
      echo "$session.log" >&2
      cat "$work/$session.log" >&2
    done
    db -x -c "select application_name, pid, state, wait_event_type, wait_event, query
      from pg_stat_activity where datname = current_database()" >&2
  fi
  for pid in "$s1_pid" "$s2_pid"; do
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; fi
  done
  rm -f "$work/s1.in" "$work/s1.log" "$work/s2.log"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

: >"$work/s1.log"
: >"$work/s2.log"
mkfifo "$work/s1.in"
owner=$(db -c 'insert into auth.users (id) values (gen_random_uuid()) returning id')
task=$(db -c "insert into public.fm_tasks (user_id, title) values ('$owner', '並列の分解') returning id")
db -c "insert into public.fm_task_steps (user_id, task_id, title) values ('$owner', '$task', 'old')"

replace() {
  export PGAPPNAME="$1"
  exec psql -XqAt -v ON_ERROR_STOP=1 \
    -c "set role authenticated; set request.jwt.claim.sub = '$owner'" \
    -c 'begin' \
    -c "select title from public.fm_replace_task_steps('$task', jsonb_build_array(
          jsonb_build_object('title', '$1-a', 'minutes', 5),
          jsonb_build_object('title', '$1-b', 'minutes', 10)), '', 'normal') order by position" \
    -f -
}

wait_for() {
  attempts=0
  until "$@"; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 100 ]; then return 1; fi
    sleep 0.1
  done
}

replace s1 <"$work/s1.in" >"$work/s1.log" 2>&1 &
s1_pid=$!
exec 3>"$work/s1.in"
if ! wait_for grep -Fxq s1-b "$work/s1.log"; then
  echo 's1 の置き換え完了を確認できなかった' >&2
  exit 1
fi

replace s2 3>&- >"$work/s2.log" 2>&1 <<'SQL' &
commit;
SQL
s2_pid=$!
s2_waits_for_s1() {
  blocked=$(db -c "select exists (
    select from pg_stat_activity s1 join pg_stat_activity s2 on s1.pid = any(pg_blocking_pids(s2.pid))
    where s1.application_name = 's1' and s2.application_name = 's2' and s2.wait_event_type = 'Lock'
  )")
  [ "$blocked" = t ]
}
if ! wait_for s2_waits_for_s1; then
  echo 's2 が s1 のロックを待つ状態を確認できなかった' >&2
  exit 1
fi

echo 'commit;' >&3
exec 3>&-
wait "$s1_pid"
s1_pid=
wait "$s2_pid"
s2_pid=
pending=$(db -c "select array_agg(title order by position, title) from public.fm_task_steps
  where task_id = '$task' and done_at is null")
if [ "$pending" != '{s2-a,s2-b}' ]; then
  echo "置き換え後の未完了の歩: $pending (期待値 {s2-a,s2-b})" >&2
  exit 1
fi
echo 'concurrent replace_task_steps ok'
