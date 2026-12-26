import { expect, it, vi } from "vitest";
import type { McpContext } from "../../src/mcp/agent-tools";
import { Db } from "../../src/db";
import { runTool } from "../../src/mcp/tool-run";
import { env } from "../calls/scheduling/ring-support";

const bindings = await env("TOOLS", "unused");
function connection(answer: unknown = []) {
  const fetcher = vi.fn(() => Promise.resolve(Response.json(answer)));
  const ctx: McpContext = {
    surface: "mcp", maxEffect: "write", db: new Db("https://db.example.invalid", "public", "public", fetcher),
    tokenHash: "fixture", env: bindings, reserveQueries: () => Promise.resolve(null), onCreated: vi.fn(),
  };
  return { ctx, fetcher };
}

it("未知の名前も別の入口の道具も実行せず、モデルに直し方を返す", async () => {
  const { ctx, fetcher } = connection();
  for (const name of ["get_context", "constructor", "__proto__"]) {
    expect(await runTool(name, {}, ctx)).toMatchObject({ kind: "respond_to_model", code: "unknown_tool", fix: /名前/u });
  }
  expect(await runTool("list_tasks", {}, {
    surface: "call", userId: crypto.randomUUID(), env: bindings, maxEffect: "propose",
  })).toMatchObject({ kind: "respond_to_model", code: "unknown_tool" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("引数の誤りは値を引用せず、直せる項目を示す", async () => {
  const { ctx, fetcher } = connection();
  const result = await runTool("get_schedule", { days: "日数の代わりに書いた文" }, ctx);
  expect(result).toMatchObject({ kind: "respond_to_model", code: "invalid_arguments", detail: "days invalid_type", fix: /入力/u });
  expect(JSON.stringify(result)).not.toContain("日数の代わり");
  expect(fetcher).not.toHaveBeenCalled();
});

it("読むだけの入口では提案を、提案までの入口では直接の更新を止める", async () => {
  const { ctx, fetcher } = connection();
  const blocked = { kind: "blocked", code: "effect_not_allowed" };
  expect(await runTool("add_task", { title: "原稿を書く" }, { ...ctx, maxEffect: "read" })).toEqual(blocked);
  expect(await runTool("attach_preparation", {
    task_id: crypto.randomUUID(), summary: "索引の一覧",
  }, { ...ctx, maxEffect: "propose" })).toEqual(blocked);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await runTool("list_tasks", {}, { ...ctx, maxEffect: "read" })).toEqual({
    kind: "ok", forModel: { tasks: [] }, structured: { tasks: [] },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("接続の許可不足で止まり、既存のタスク一覧で代用しない", async () => {
  const { ctx, fetcher } = connection({ error: "insufficient_scope" });
  expect(await runTool("list_tasks", { requested_only: true }, ctx)).toEqual({ kind: "blocked", code: "insufficient_scope" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("大きすぎる結果は本文を付けずに絞り込みを促す", async () => {
  const { ctx } = connection([{
    id: crypto.randomUUID(), title: "候補".repeat(50000), goal: "", updated_at: "2026-12-25T01:00:00Z",
    due_at: null, planned_at: null, steps: [], nodes: [],
  }]);
  const result = await runTool("list_tasks", {}, ctx);
  expect(result).toMatchObject({ kind: "respond_to_model", code: "result_too_large", fix: /絞/u });
  expect(JSON.stringify(result)).not.toContain("候補");
});

it("実行中の障害は例外の内容を出さず終了する", async () => {
  const { ctx, fetcher } = connection();
  fetcher.mockRejectedValueOnce(new Error("上流の本文"));
  expect(await runTool("list_tasks", {}, ctx)).toEqual({ kind: "fatal", code: "temporarily_unavailable" });
});

it("上流の応答形式に問題があってもモデルの入力エラーにしない", async () => {
  const { ctx } = connection({ id: "不正な応答" });
  expect(await runTool("get_introduction", {}, ctx)).toEqual({ kind: "fatal", code: "temporarily_unavailable" });
});
