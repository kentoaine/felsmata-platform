import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { app } from "../src/index";

const env = {
  SUPABASE_URL: "https://db.example.invalid", SUPABASE_PUBLISHABLE_KEY: "publishable",
  GROUP_LIMITER: { limit: () => Promise.resolve({ success: true }) },
};
const web = "https://web.example.invalid";
const userId = crypto.randomUUID();
const memberId = crypto.randomUUID();
const groupId = crypto.randomUUID();
const taskId = crypto.randomUUID();
const base = `/v1/groups/${groupId}`;
const { privateKey, publicKey } = await generateKeyPair("ES256");
const jwks = { keys: [{ ...await exportJWK(publicKey), kid: "local", alg: "ES256" }] };
const jwt = await new SignJWT({ role: "authenticated" }).setSubject(userId)
  .setIssuer(`${env.SUPABASE_URL}/auth/v1`).setAudience("authenticated")
  .setProtectedHeader({ alg: "ES256", kid: "local" }).setExpirationTime("5m").sign(privateKey);

function fakeDb(data: unknown = [], status = 200) {
  const db = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe(env.SUPABASE_URL);
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${jwt}`);
    return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
  });
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    return Promise.resolve(url.pathname === "/auth/v1/.well-known/jwks.json" ? Response.json(jwks) : db(url, init));
  });
  return db;
}

function request(method: string, path: string, body?: object | string) {
  return app.request(path, {
    method, headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }, env);
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  { action: "create", path: "/v1/groups", body: { id: groupId, name: "研究会" }, result: groupId, status: 201 },
  { action: "accept", path: "/v1/groups/invites/accept", body: { token: crypto.randomUUID() }, result: "pending", status: 200 },
])("$action の回数を本人ごとに数え、上限で DB に送る前に 429 を返す", async ({ action, path, body, result, status }) => {
  const db = fakeDb(result);
  const limit = vi.spyOn(env.GROUP_LIMITER, "limit");
  expect((await request("POST", path, body)).status).toBe(status);
  limit.mockResolvedValueOnce({ success: false });
  const blocked = await request("POST", path, body);
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toEqual({ error: "rate_limited" });
  const counter = { key: `${action}:${userId}` };
  expect(limit.mock.calls).toEqual([[counter], [counter]]);
  expect(db).toHaveBeenCalledTimes(1);
});

it.each([
  { title: "" }, { title: "題".repeat(121) }, { start_at: "2026-12-11", due_at: "2026-12-10" },
  { status: "archived" },
])("タスクの不正な入力 %j は DB に届かない", async (change) => {
  const db = fakeDb();
  const res = await request("POST", `${base}/tasks`, { title: "準備", scope: "team", ...change });
  expect(res.status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("壊れた JSON を応答に含めずに拒否する", async () => {
  const db = fakeDb();
  const token = crypto.randomUUID();
  const res = await request("POST", "/v1/groups/invites/accept", `{"token":"${token}`);
  expect(res.status).toBe(400);
  expect(await res.text()).not.toContain(token);
  expect(db).not.toHaveBeenCalled();
});

it.each([
  [200, "", "pending"], [200, "", "active"], [403, "", "forbidden"],
  [403, "invite expired", "invite_expired"], [403, "invite revoked", "invite_revoked"],
] as const)("招待トークンは RPC の本文にだけ渡す (%i %s %s)", async (status, reason, code) => {
  const token = crypto.randomUUID();
  const db = fakeDb(status === 200 ? code : { message: reason || token }, status);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", "/v1/groups/invites/accept", { token });
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual(status === 200 ? { status: code } : { error: code });
  expect(db.mock.calls.map(([url, init]) => [url.pathname + url.search, init.method, init.body])).toEqual([
    ["/rest/v1/rpc/fm_group_accept_invite", "POST", JSON.stringify({ p_token: token })],
  ]);
  expect(log.mock.calls).toEqual(status === 200 ? [] : [["PostgREST", "fm_group_accept_invite", 403]]);
});

it.each([204, 404])("招待取消は id だけを要求し、対象行の有無を返す (%i)", async (status) => {
  const id = crypto.randomUUID();
  const db = fakeDb(status === 204 ? [{ id }] : []);
  expect((await request("DELETE", `${base}/invites/${id}`)).status).toBe(status);
  expect(db.mock.calls.map(([url]) => Object.fromEntries(url.searchParams))).toEqual([{
    group_id: `eq.${groupId}`, id: `eq.${id}`, revoked_at: "is.null", select: "id",
  }]);
});

it.each([
  ["POST", `${base}/members/${memberId}/approve`, "fm_group_approve_membership", { p_user_id: memberId }],
  ["DELETE", `${base}/members/${memberId}`, "fm_group_set_membership", { p_user_id: memberId, p_status: "removed" }],
  ["POST", `${base}/leave`, "fm_group_set_membership", { p_user_id: userId, p_status: "left" }],
] as const)("所属の変更 %s %s は対象と操作に必要な RPC 引数だけを送る", async (method, path, rpc, args) => {
  const db = fakeDb(null, 204);
  expect((await request(method, path)).status).toBe(204);
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.method, init.body])).toEqual([
    [`/rest/v1/rpc/${rpc}`, "POST", JSON.stringify({ p_group_id: groupId, ...args })],
  ]);
});

it.each(["POST", "PATCH"])("種類の %s は前後の空白を除いた名前を1〜40文字に制限する", async (method) => {
  const id = crypto.randomUUID();
  const path = method === "POST" ? `${base}/task-types` : `${base}/task-types/${id}`;
  const name = "種".repeat(40);
  const db = fakeDb([{ id, group_id: groupId, name, color_token: "blue", position: 0 }]);
  for (const invalid of [" ", name + "類"]) {
    expect((await request(method, path, { name: invalid })).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect((await request(method, path, { name: ` ${name} ` })).status).toBe(method === "POST" ? 201 : 200);
  const values = method === "POST" ? { name, group_id: groupId } : { name };
  expect(db.mock.calls.map(([, init]) => init.body)).toEqual([JSON.stringify(values)]);
});

it("開始日だけの変更が保存済みの期限を越えたときも入力エラーになる", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  fakeDb({ code: "23514" }, 400);
  const res = await request("PATCH", `${base}/tasks/${taskId}`, { start_at: "2026-12-15" });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invalid_input" });
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_tasks", 400]]);
});

it("タスクの絞り込みをグループと担当を含めて DB に渡す", async () => {
  const db = fakeDb();
  const typeId = crypto.randomUUID();
  expect((await request("GET", `${base}/tasks?scope=team&type_id=${typeId}&status=todo&assignee=${userId}`)).status).toBe(200);
  expect(db.mock.calls.map(([url]) => Object.fromEntries(url.searchParams))).toMatchObject([{
    group_id: `eq.${groupId}`, scope: "eq.team", type_id: `eq.${typeId}`, status: "eq.todo", "matched.user_id": `eq.${userId}`,
  }]);
});

it("割り当てにグループと対象を明示し、DB の拒否を 403 で返す", async () => {
  const db = fakeDb({ message: taskId }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", `${base}/tasks/${taskId}/assignments`, { user_id: userId });
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: "forbidden" });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.body])).toEqual([[
    "/rest/v1/rpc/fm_group_assign_task", JSON.stringify({ p_group_id: groupId, p_task_id: taskId, p_user_id: userId }),
  ]]);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_assign_task", 403]]);
});

const httpWeb = "http://web.example.invalid";

it.each<[string, string, string | null]>([
  ["/v1/groups", web, web], [base, web, web], [base, web + ".other", null],
  [base, httpWeb, null],
  ["/v1/tasks", web, null], ["/v1/groups-other", web, null],
])("CORS の適用範囲 %s と Origin %s", async (path, origin, expected) => {
  const res = await app.request(path, { method: "OPTIONS", headers: {
    Origin: origin, "Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization,content-type",
  } }, { ...env, BUTCHINGU_WEB_ORIGINS: `${httpWeb}, ${web}` });
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(expected);
  if (expected) {
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("authorization");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("PATCH");
  }
});

it("未認証の応答もオリジンの設定に従う", async () => {
  for (const allowed of [undefined, web]) {
    const res = await app.request("/v1/groups", { headers: { Origin: web } }, { ...env, BUTCHINGU_WEB_ORIGINS: allowed });
    expect(res.status).toBe(401);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(allowed ?? null);
  }
});
