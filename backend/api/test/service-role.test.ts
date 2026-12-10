import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

// service role の鍵は Slack のトークンの読み出し・書き込み（導入）・無効化と、投稿先の設定だけに使う。
// 20:01 の決定は3つ（トークンの読み出し・書き込み（導入）・無効化）。set_channel は拡張（本人の確認待ち）。
const src = join(import.meta.dirname, "..", "src");
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter(path => path.endsWith(".ts"))
  .map(path => ({ path: relative(src, join(src, path)), code: readFileSync(join(src, path), "utf8") }));
const filesWith = (word: string) => sources.filter(file => file.code.includes(word)).map(file => file.path).sort();
const groupSlack = sources.find(file => file.path === join("routes", "group-slack.ts"))?.code ?? "";
const serviceWindow = /\nfunction serviceDb\([^]*?\n\}\n/u.exec(groupSlack)?.[0] ?? "";

it("service role の鍵と窓口は env.ts と routes/group-slack.ts の外に出てこない", () => {
  expect(filesWith("SUPABASE_SERVICE_ROLE_KEY")).toEqual(["env.ts", join("routes", "group-slack.ts")]);
  expect(filesWith("serviceDb")).toEqual([join("routes", "group-slack.ts")]);
});

it("service role の窓口が呼ぶのは token・disable・complete・set_channel の4つの RPC だけ", () => {
  expect(serviceWindow).toContain("SUPABASE_SERVICE_ROLE_KEY");
  const calls = [...serviceWindow.matchAll(/\bdb\.(\w+)\(\s*"(\w+)"/gu)].map(([, method = "", name = ""]) => `${method} ${name}`);
  expect(calls).toEqual(["rpc fm_group_slack_token", "rpc fm_group_slack_disable", "rpc fm_group_slack_complete",
    "rpc fm_group_slack_set_channel"]);
  // Db そのものは窓口の外に渡さない（宣言と4つの RPC のほかに db が出てこない）。
  expect([...serviceWindow.matchAll(/\bdb\b/gu)]).toHaveLength(5);
  expect([...groupSlack.matchAll(/SUPABASE_SERVICE_ROLE_KEY/gu)]).toHaveLength(1);
  expect([...groupSlack.matchAll(/new Db\(/gu)]).toHaveLength(1);
});
