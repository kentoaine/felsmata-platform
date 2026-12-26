import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { app } from "../src/index";

const env = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_PUBLISHABLE_KEY: "publishable" } as Env;

function rpc(body: object, bearer: string | null) {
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
});
