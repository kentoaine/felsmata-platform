#!/bin/sh
# 使い捨ての PostgreSQL にスキーマを流し、RLS と MCP 用の関数を確かめる。
set -eu
export LC_ALL=C
here=$(cd "$(dirname "$0")" && pwd)
# Unix ソケットのパスには長さの上限があるので、短い場所に作る。
work=$(mktemp -d "${FM_PG_TMP:-/tmp}/fmpg.XXXXXX")
cleanup() {
  if [ -f "$work/data/postmaster.pid" ]; then pg_ctl -D "$work/data" -m immediate stop >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
initdb -D "$work/data" -U postgres --locale=C -E UTF8 -A trust >/dev/null
pg_ctl -D "$work/data" -o "-c listen_addresses='' -k $work" -w start >/dev/null
local_psql() { psql -X -h "$work" -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
run() { local_psql -U postgres -f "$1"; }
migrate() { local_psql -U fm_migrator "$@"; }
run "$here/bootstrap.sql"
for f in "$here"/../migrations/*.sql; do
  case ${f##*/} in
    20261207000300_fm_placements.sql) run "$here/task_tree_history.sql" ;;
    20261210000900_fm_team_task_to_inbox.sql)
      migrate -c 'alter default privileges in schema public grant execute on functions to anon' \
        -f "$f" -c 'alter default privileges in schema public revoke execute on functions from anon'
      continue ;;
    20261218000100_fm_task_nodes.sql) run "$here/task_tree_seed.sql" ;;
    20261218000102_fm_task_node_sync.sql) sh "$here/task_tree_rollback.sh" "$work" "$f" ;;
    20261219000100_fm_group_connectors.sql) run "$here/group_connector_seed.sql" ;;
    20261220000400_fm_memory_vectors.sql) run "$here/memory_embeddings_seed.sql" ;;
  esac
  migrate -f "$f"
done
run "$here/memory_embeddings.sql"
run "$here/memory_ranking.sql"
if [ "${FM_MEMORY_BENCHMARK:-0}" = 1 ]; then run "$here/memory_search_benchmark.sql"; fi
run "$here/group_connectors.sql"
run "$here/task_tree_migration.sql"
run "$here/rls.sql"
run "$here/ring_for_calls.sql"
run "$here/task_completion.sql"
run "$here/mcp_oauth.sql"
run "$here/mcp_links.sql"
run "$here/mcp_proposals.sql"
run "$here/context_items.sql"
run "$here/introduction_dialogues.sql"
sh "$here/mcp_oauth_approve_concurrent.sh" "$work"
run "$here/task_actuals.sql"
run "$here/replace_task_steps.sql"
sh "$here/replace_task_steps_concurrent.sh" "$work"
run "$here/task_breakdown.sql"
run "$here/task_tree.sql"
run "$here/task_tree_sync.sql"
run "$here/task_tree_api.sql"
run "$here/action_progress.sql"
run "$here/task_time_actuals.sql"
run "$here/action_sizes.sql"
run "$here/action_reactions.sql"
run "$here/day_decisions.sql"
run "$here/place_outcomes.sql"
run "$here/place_prompts.sql"
run "$here/call_review.sql"
local_psql -U postgres -v contexts="$(cat "$here/life_context.json")" -f "$here/life_context.sql"
run "$here/task_questions.sql"
run "$here/groups.sql"
run "$here/group_meetings.sql"
run "$here/group_meeting_attendance.sql"
run "$here/group_muripo.sql"
run "$here/group_membership_concurrent.sql"
run "$here/day_answers.sql"
run "$here/call_day_answer.sql"
run "$here/call_action_progress.sql"
run "$here/requested_preparation.sql"
run "$here/explicit_preparation_requests.sql"
run "$here/preparation_sessions.sql"
run "$here/memory_jobs_concurrent.sql"
run "$here/group_assignment_concurrent.sql"
run "$here/group_task_requests.sql"
run "$here/group_condition_shares.sql"
run "$here/group_share_concurrent.sql"
run "$here/group_notices.sql"
run "$here/group_notice_concurrent.sql"
run "$here/group_slack.sql"
run "$here/group_slack_concurrent.sql"
run "$here/group_task_links.sql"
run "$here/task_tree_concurrent.sql"
run "$here/task_links.sql"
run "$here/day_proposals.sql"
run "$here/mcp_proposals_concurrent.sql"
run "$here/introduction_dialogues_concurrent.sql"
run "$here/task_corrections.sql"
