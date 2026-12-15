#!/bin/sh
set -eu
work=$1
export PGHOST="$work" PGUSER=postgres PGDATABASE=postgres PGOPTIONS='-c statement_timeout=20s'
db() { psql -XqAt -v ON_ERROR_STOP=1 "$@"; }

first_pid=
second_pid=
cleanup() {
  status=$?
  trap - EXIT
  for pid in "$first_pid" "$second_pid"; do
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi
  done
  if [ "$status" -ne 0 ]; then cat "$work"/approve-*.log >&2; fi
  rm -f "$work/approve-first.in" "$work"/approve-*.log
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

owner=$(db -c 'insert into auth.users (id) values (gen_random_uuid()) returning id')
db -c "set role authenticated; set request.jwt.claim.sub = '$owner';
  select public.fm_mcp_pairing_offer(repeat('a', 64))" >/dev/null
request=$(db -c "set role anon; select public.fm_oauth_begin(
  'fmcl_test', 'Client', 'https://client.example/cb', repeat('b', 43), null, 'schedule')")

approve() {
  export PGAPPNAME="$1"
  exec psql -XqAt -v ON_ERROR_STOP=1 -c 'begin; set local role anon' \
    -c "select res ->> 'status', res ->> 'repeat' from
      public.fm_oauth_approve('$request', repeat('a', 64), repeat('c', 64)) res" -f -
}
wait_for() {
  attempts=0
  until "$@"; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 100 ]; then return 1; fi
    sleep 0.1
  done
}
second_waits_for_first() {
  blocked=$(db -c "select exists (
    select from pg_stat_activity a join pg_stat_activity b on a.pid = any(pg_blocking_pids(b.pid))
    where a.application_name = 'approve-first' and b.application_name = 'approve-second'
  )")
  [ "$blocked" = t ]
}

mkfifo "$work/approve-first.in"
approve approve-first <"$work/approve-first.in" >"$work/approve-first.log" 2>&1 &
first_pid=$!
exec 3>"$work/approve-first.in"
wait_for grep -Fxq 'ok|false' "$work/approve-first.log"

approve approve-second 3>&- >"$work/approve-second.log" 2>&1 <<'SQL' &
commit;
SQL
second_pid=$!
wait_for second_waits_for_first
echo 'commit;' >&3
exec 3>&-
wait "$first_pid"
first_pid=
wait "$second_pid"
second_pid=
grep -Fxq 'ok|true' "$work/approve-second.log"

state=$(db -c "select count(*) = 1 and not exists (select from fm_private.mcp_pairing where user_id = '$owner')
  from fm_private.oauth_requests where id = '$request' and code_hash = repeat('c', 64) and attempts = 2")
[ "$state" = t ]
echo 'concurrent mcp_oauth_approve ok'
