import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { app } from "../src/index";
import { upcoming } from "../src/scheduler";

const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "publishable" } as Env;
const connection = `fm_${"a".repeat(40)}`;

function rpc(body: object, bearer: string | null = connection) {
  return app.request("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  }, env);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("API の入口", () => {
  it("トークンなしで本人のデータに届かない", async () => {
    const response = await app.request("/v1/tasks", {}, env);
    expect(response.status).toBe(401);
  });

  it("MCP は接続用の文字列なしでは使えない", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null);
    expect(response.status).toBe(401);
  });

  it("MCP の道具に健康の数値を返すものがない", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const body: { result: { tools: { name: string }[] } } = await response.json();
    expect(body.result.tools.map((tool) => tool.name)).toEqual([
      "list_tasks", "get_condition_level", "add_task", "claim_prep_requests", "complete_prep_request",
    ]);
  });

  it("MCP の呼び出しは DB の関数を公開用の鍵で呼ぶ", async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(Response.json([{ id: "t", title: "レポート" }])));
    vi.stubGlobal("fetch", fetchMock);
    const response = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_tasks" } });
    const body: { result: { content: { text: string }[] } } = await response.json();
    expect(body.result.content[0]?.text).toContain("レポート");
    const [url, init] = fetchMock.mock.calls[0] ?? ["", {}];
    expect(url).toBe("https://example.supabase.co/rest/v1/rpc/fm_mcp_tasks");
    expect(init.body).toBe(JSON.stringify({ p_key: connection }));
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer publishable");
  });

  it("MCP の上流 401 は JSON-RPC エラーで返し、ログには RPC 名とステータスを記録する", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 401 })));
    const response = await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_tasks" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32602, message: "database_unauthorized" } });
    expect(log.mock.calls).toEqual([["PostgREST", "fm_mcp_tasks", 401]]);
  });
});

describe("upcoming", () => {
  it("過ぎた着信を捨て、時刻順にして重複を除く", () => {
    const now = Date.parse("2026-12-07T08:00:00+09:00");
    const result = upcoming([
      { at: now + 60_000, kind: "checkin" },
      { at: now - 3_600_000, kind: "morning" },
      { at: now + 60_000, kind: "evening" },
      { at: now + 30_000, kind: "morning" },
    ], now);
    expect(result.map((call) => call.kind)).toEqual(["morning", "checkin"]);
  });
});
