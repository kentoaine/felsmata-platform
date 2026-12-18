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

it("service role の鍵と窓口をコネクタと定期通知に限る", () => {
  expect(filesWith("SUPABASE_SERVICE_ROLE_KEY")).toEqual(["connector-service.ts", "env.ts"]);
  expect(filesWith("serviceDb")).toEqual(["connector-service.ts"]);
  expect(filesWith("connectorService")).toEqual(["connector-service.ts", join("routes", "group-connectors.ts")]);
  expect(filesWith("noticeService")).toEqual(["condition-notices.ts", "connector-service.ts"]);
});

it("窓口は接続用5つと定期通知用4つの RPC だけを呼び、Db を渡さない", () => {
  expect(serviceWindow).toContain("SUPABASE_SERVICE_ROLE_KEY");
  const calls = [...serviceWindow.matchAll(/\bdb\.(\w+)\(\s*"(\w+)"/gu)].map(([, method = "", name = ""]) => `${method} ${name}`);
  expect(calls).toEqual(["rpc fm_group_connector_disable", "rpc fm_group_connector_target", "rpc fm_group_connector_complete",
    "rpc fm_group_connector_set_channel", "rpc fm_group_connector_line_leave", "rpc fm_group_notice_candidates",
    "rpc fm_group_notice_begin", "rpc fm_group_notice_send_begin", "rpc fm_group_notice_finish"]);
  expect([...serviceWindow.matchAll(/\bdb\b/gu)]).toHaveLength(10);
  expect([...service.matchAll(/SUPABASE_SERVICE_ROLE_KEY/gu)]).toHaveLength(1);
  expect([...service.matchAll(/new Db\(/gu)]).toHaveLength(1);
});
