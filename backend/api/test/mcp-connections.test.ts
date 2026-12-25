import { afterEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { env, fakeDb, request } from "./group-request";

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
