import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

const src = join(import.meta.dirname, "..", "src");
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter(path => path.endsWith(".ts"))
  .map(path => ({ path: relative(src, join(src, path)), code: readFileSync(join(src, path), "utf8") }));
const filesWith = (word: string) => sources.filter(file => file.code.includes(word)).map(file => file.path).sort();
const groupConnectors = sources.find(file => file.path === join("routes", "group-connectors.ts"))?.code ?? "";
const serviceWindow = /\nfunction serviceDb\([^]*?\n\}\n/u.exec(groupConnectors)?.[0] ?? "";

it("service role の鍵と窓口は env.ts と routes/group-connectors.ts の外に出てこない", () => {
  expect(filesWith("SUPABASE_SERVICE_ROLE_KEY")).toEqual(["env.ts", join("routes", "group-connectors.ts")]);
  expect(filesWith("serviceDb")).toEqual([join("routes", "group-connectors.ts")]);
});

it("service role の窓口が呼ぶのは target・disable・complete・set_channel・line_leave の5つの RPC だけ", () => {
  expect(serviceWindow).toContain("SUPABASE_SERVICE_ROLE_KEY");
  const calls = [...serviceWindow.matchAll(/\bdb\.(\w+)\(\s*"(\w+)"/gu)].map(([, method = "", name = ""]) => `${method} ${name}`);
  expect(calls).toEqual(["rpc fm_group_connector_target", "rpc fm_group_connector_disable", "rpc fm_group_connector_complete",
    "rpc fm_group_connector_set_channel", "rpc fm_group_connector_line_leave"]);
  // Db そのものは窓口の外に渡さない（宣言と5つの RPC のほかに db が出てこない）。
  expect([...serviceWindow.matchAll(/\bdb\b/gu)]).toHaveLength(6);
  expect([...groupConnectors.matchAll(/SUPABASE_SERVICE_ROLE_KEY/gu)]).toHaveLength(1);
  expect([...groupConnectors.matchAll(/new Db\(/gu)]).toHaveLength(1);
});
