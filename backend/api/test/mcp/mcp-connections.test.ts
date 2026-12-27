import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import { newSecret } from "../../src/mcp/oauth";
import { hash } from "./fake-mcp-db";
import { env, fakeDb, request } from "../groups/group-request";

const origin = "https://api.felsmata.test";
const path = "/v1/mcp/connections";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("本人の有効な schedule 接続について、戻り先と予定の最終読取時刻を返す", async () => {
  const grant = {
    id: crypto.randomUUID(), client_name: "AI エージェント", redirect_host: "agent.example",
    created_at: "2026-12-15T07:00:00+09:00", last_used_at: "2026-12-16T07:00:00+09:00", last_schedule_read_at: null,
  };
  const connections = [grant, {
    ...grant, id: crypto.randomUUID(), redirect_host: "other.example", last_schedule_read_at: "2026-12-16T06:35:00+09:00",
  }];
  const db = fakeDb(connections.map((row, i) => ({ ...row, client_id: "internal", scope: i ? "schedule context" : "schedule" })));
  const response = await request("GET", origin + path);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({
    serverUrl: origin + "/mcp", connections: connections.map((row, i) => ({
      ...row, can_prepare: i === 1, can_queue_preparation: i === 1, can_introduce: i === 1,
    })),
  });
  const url = db.mock.calls[0]?.[0];
  expect(url?.pathname).toBe("/rest/v1/fm_mcp_grants");
  expect(url?.searchParams.get("select")).toBe("id,client_name,redirect_host,created_at,last_used_at,last_schedule_read_at,scope");
  expect(url?.searchParams.get("scope")).toBe("like.schedule*");
  expect(url?.searchParams.get("revoked_at")).toBe("is.null");
});

it("古い範囲や不明な範囲を含む接続では下準備を依頼できない", async () => {
  const scopes = ["schedule", "schedule prep", "schedule context-extra", "schedule context admin"];
  fakeDb(scopes.map(scope => ({
    id: crypto.randomUUID(), client_name: "AI", redirect_host: "agent.example", scope,
    created_at: "2026-12-15T07:00:00+09:00", last_used_at: null, last_schedule_read_at: null,
  })));
  expect(await (await request("GET", path)).json()).toMatchObject({
    connections: scopes.map(() => ({ can_prepare: false, can_queue_preparation: false, can_introduce: false })),
  });
});

it("認証のない接続一覧・確認コードの発行・取り消しは拒む", async () => {
  const db = fakeDb();
  for (const [method, route] of [["GET", path], ["POST", "/v1/mcp/pairing"], ["DELETE", path + "/" + crypto.randomUUID()]] as const) {
    expect((await app.request(route, { method }, env)).status).toBe(401);
  }
  expect(db).not.toHaveBeenCalled();
});

it("確認コードは本人にだけ返し、DB へはハッシュだけを渡す", async () => {
  const expiresAt = "2026-12-15T07:10:00+09:00";
  const db = fakeDb(expiresAt);
  const response = await request("POST", "/v1/mcp/pairing", {});
  expect(response.status).toBe(201);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const body: { code: string; expiresAt: string } = await response.json();
  expect(body.expiresAt).toBe(expiresAt);
  expect(body.code).toMatch(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  expect(db.mock.calls[0]?.[0].pathname).toBe("/rest/v1/rpc/fm_mcp_pairing_offer");
  expect(db.mock.calls[0]?.[1].body).toMatch(/^\{"p_code_hash":"[a-f0-9]{64}"\}$/);
});

it("指定した接続だけを取り消す", async () => {
  const id = crypto.randomUUID();
  const db = fakeDb([{ id }]);
  const response = await request("DELETE", path + "/" + id);
  expect(response.status).toBe(204);
  expect(db.mock.calls[0]?.[0].searchParams.get("id")).toBe("eq." + id);
  expect(db.mock.calls[0]?.[1].method).toBe("PATCH");
  expect(db.mock.calls[0]?.[1].body).toMatch(/^\{"revoked_at":"[^"]+"\}$/);
});

it.each([
  "claude", "muse", "dot", "grok_bot", "claude_code", "codex", "grok_build", "other",
])("署名済みの本人にだけ鍵付き URL を返し、DB にはハッシュだけを渡す %s", async client => {
  const issued = { connectionId: crypto.randomUUID(), expiresAt: "2026-12-27T00:15:00+09:00" };
  const db = fakeDb(issued);
  const response = await request("POST", origin + "/v1/mcp/links", { client });
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const result: { url: string } = await response.json();
  const url = new URL(result.url);
  const key = url.searchParams.get("k") ?? "";
  expect(/^fma_[a-zA-Z0-9_-]{43}$/u.test(key)).toBe(true);
  expect(result).toEqual({ ...issued, url: origin + "/mcp?k=" + key });
  expect(db.mock.calls[0]?.[0].pathname).toBe("/rest/v1/rpc/fm_mcp_issue_link");
  expect(db.mock.calls[0]?.[1].body).toBe(JSON.stringify({ p_client: client, p_token_hash: hash(key) }));
});

it("鍵付き URL の発行では認証、不正な入力、発行枠の超過を区別する", async () => {
  const route = "/v1/mcp/links";
  const db = fakeDb({ error: "limit" });
  expect((await app.request(route, { method: "POST" }, env)).status).toBe(401);
  for (const input of [{}, { client: "unknown" }, { client: "codex", scope: "schedule" }]) {
    expect((await request("POST", route, input)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  const limited = await request("POST", route, { client: "codex" });
  expect(limited.status).toBe(429);
  expect(await limited.json()).toEqual({ error: "rate_limited" });
});

it("鍵で MCP を呼べて、Bearer が同時にある場合は Bearer を検証する", async () => {
  const key = newSecret("fma_");
  const other = newSecret("fma_");
  const db = vi.fn((url: string, init: RequestInit) => {
    expect(new URL(url).pathname).toBe("/rest/v1/rpc/fm_mcp_auth");
    return Promise.resolve(Response.json(init.body === JSON.stringify({ p_token_hash: hash(key) })));
  });
  vi.stubGlobal("fetch", db);
  const call = (query: string, token?: string) => app.request(origin + "/mcp?" + query, {
    method: "POST", headers: token ? { Authorization: "Bearer " + token } : {},
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  }, env);

  const initialized = await call("k=" + key);
  expect(initialized.status).toBe(200);
  expect(await initialized.json()).toMatchObject({ result: { serverInfo: { name: "felsmata" } } });
  expect((await call("k=" + other, key)).status).toBe(200);
  expect((await call("k=" + key, other)).status).toBe(401);
  for (const query of ["k=", "k=invalid", "k=" + other, "k=" + key + "&k=" + key]) {
    const response = await call(query);
    expect(response.status).toBe(404);
    expect(response.headers.has("www-authenticate")).toBe(false);
    expect((await response.text()).includes(key)).toBe(false);
  }
  expect(db).toHaveBeenCalledTimes(4);
});

it("鍵を付けた探索には OAuth の案内を返さない", async () => {
  for (const name of ["oauth-protected-resource", "oauth-protected-resource/mcp", "oauth-authorization-server"]) {
    const url = origin + "/.well-known/" + name;
    expect((await app.request(url, {}, env)).status).toBe(200);
    expect((await app.request(url + "?k=invalid", {}, env)).status).toBe(404);
  }
});

it("鍵付き URL で 2025-06-18 の初期化と 2026-07-28 の探索が同じ道具を案内する", async () => {
  const key = newSecret("fma_");
  const url = origin + "/mcp?k=" + key;
  const db = vi.fn((u: string, init: RequestInit) => {
    expect(new URL(u).pathname).toBe("/rest/v1/rpc/fm_mcp_auth");
    return Promise.resolve(Response.json(init.body === JSON.stringify({ p_token_hash: hash(key) })));
  });
  vi.stubGlobal("fetch", db);
  const legacy = await app.request(url, {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
  }, env);
  const first: { result: { protocolVersion: string; instructions: string } } = await legacy.json();
  expect(first.result.protocolVersion).toBe("2025-06-18");
  expect(first.result.instructions).toContain("answer_introduction");
  const version = "2026-07-28";
  const modern = await app.request(url, {
    method: "POST", headers: { "MCP-Protocol-Version": version, "Mcp-Method": "server/discover" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "server/discover", params: {
      _meta: { "io.modelcontextprotocol/protocolVersion": version },
    } }),
  }, env);
  const second: { result: { supportedVersions: string[]; instructions: string; resultType: string } } = await modern.json();
  expect(second.result).toMatchObject({ resultType: "complete", instructions: first.result.instructions });
  expect(second.result.supportedVersions).toContain(version);
  expect(db).toHaveBeenCalledTimes(2);
});
