import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "src");
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter(path => path.endsWith(".ts"))
  .map(path => ({ path: relative(src, join(src, path)), code: readFileSync(join(src, path), "utf8") }));
const filesWith = (word: string) => sources.filter(file => file.code.includes(word)).map(file => file.path).sort();
const service = sources.find(file => file.path === "connector-service.ts")?.code ?? "";
const serviceWindow = /\nfunction serviceDb\([^]*?\n\}\n/u.exec(service)?.[0] ?? "";

it("service role の鍵と窓口をコネクタ、定期通知、記憶のバックグラウンド処理、初回確認の文の受付、期限切れの反応の削除に限る", () => {
  expect(filesWith("SUPABASE_SERVICE_ROLE_KEY")).toEqual(["connector-service.ts", "env.ts"]);
  expect(filesWith("serviceDb")).toEqual(["connector-service.ts"]);
  expect(filesWith("connectorService")).toEqual(["connector-service.ts", join("routes", "group-connectors.ts")]);
  expect(filesWith("slackService")).toEqual(["connector-service.ts", join("routes", "group-slack.ts")]);
  expect(filesWith("taskNoticeService")).toEqual(["connector-service.ts", "group-task-notices.ts"]);
  expect(filesWith("noticeService")).toEqual(["condition-notices.ts", "connector-service.ts"]);
  expect(filesWith("expireActionReactions")).toEqual(["connector-service.ts", "index.ts"]);
  expect(filesWith("introductionService")).toEqual(["agent-introduction.ts", "connector-service.ts"]);
  expect(filesWith("memoryService")).toEqual(["connector-service.ts", "memory-background.ts"]);
});

it("窓口は接続5つ、Slack 受信4つ、依頼通知1つ、記憶6つ、初回の対話2つ、定期通知4つ、期限切れの削除1つの RPC だけを呼び、Db を渡さない", () => {
  expect(serviceWindow).toContain("SUPABASE_SERVICE_ROLE_KEY");
  const calls = [...serviceWindow.matchAll(/\bdb\.(\w+)\(\s*"(\w+)"/gu)].map(([, method = "", name = ""]) => `${method} ${name}`);
  expect(calls).toEqual(["rpc fm_group_connector_disable", "rpc fm_expire_action_reactions",
    "rpc fm_mcp_share_introduction_v2", "rpc fm_mcp_answer_introduction",
    "rpc fm_claim_embedding", "rpc fm_finish_embedding", "rpc fm_mcp_intake_memories", "rpc fm_reserve_mcp_embeddings",
    "rpc fm_claim_memory_rank", "rpc fm_finish_memory_rank",
    "rpc fm_group_connector_target", "rpc fm_group_connector_complete",
    "rpc fm_group_connector_set_channel", "rpc fm_group_connector_line_leave",
    "rpc fm_group_connector_slack_event_targets", "rpc fm_group_connector_slack_uninstall",
    "rpc fm_group_connector_slack_accept", "rpc fm_group_connector_slack_action",
    "rpc fm_group_task_notice", "rpc fm_group_notice_candidates",
    "rpc fm_group_notice_begin", "rpc fm_group_notice_send_begin", "rpc fm_group_notice_finish"]);
  expect([...serviceWindow.matchAll(/\bdb\b/gu)]).toHaveLength(24);
  expect([...service.matchAll(/SUPABASE_SERVICE_ROLE_KEY/gu)]).toHaveLength(1);
  expect([...service.matchAll(/new Db\(/gu)]).toHaveLength(1);
});
