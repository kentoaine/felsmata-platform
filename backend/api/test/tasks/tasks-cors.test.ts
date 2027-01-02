import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { app } from "../../src/index";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";

const env = {
  SUPABASE_URL: "https://db.example.invalid", SUPABASE_PUBLISHABLE_KEY: "publishable", CALL_SCHEDULER: fakeScheduler().CALL_SCHEDULER,
};
const web = "https://web.example.invalid";
const httpWeb = "http://web.example.invalid";
const allowedEnv = { ...env, BUTCHINGU_WEB_ORIGINS: `${httpWeb}, ${web}` };
const taskId = crypto.randomUUID();
const { privateKey, publicKey } = await generateKeyPair("ES256");
const jwks = { keys: [{ ...await exportJWK(publicKey), kid: "local", alg: "ES256" }] };
const jwt = await new SignJWT({ role: "authenticated" }).setSubject(crypto.randomUUID())
  .setIssuer(`${env.SUPABASE_URL}/auth/v1`).setAudience("authenticated")
  .setProtectedHeader({ alg: "ES256", kid: "local" }).setExpirationTime("5m").sign(privateKey);

function fakeDb() {
  const db = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe(env.SUPABASE_URL);
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${jwt}`);
    return init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json([]);
  });
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    return Promise.resolve(url.pathname === "/auth/v1/.well-known/jwks.json" ? Response.json(jwks) : db(url, init));
  });
  return db;
}

function preflight(path: string, method: string, origin: string, environment: object = allowedEnv, headers = "authorization") {
  return app.request(path, { method: "OPTIONS", headers: {
    Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": headers,
  } }, environment);
}

function authed(method: string, path: string, origin?: string) {
  return app.request(path, {
    method, headers: { Authorization: `Bearer ${jwt}`, ...(origin ? { Origin: origin } : {}) },
  }, allowedEnv);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each<[string, string, string]>([
  ["/v1/tasks", "GET", "GET,POST"], ["/v1/tasks", "POST", "GET,POST"], ["/v1/tasks/estimate", "POST", "POST"],
  ["/v1/task-kinds", "GET", "GET"], ["/v1/condition/today", "GET", "GET"],
])("許可した Origin の %s への %s のプリフライトが通り、許す方法とヘッダーはこの2つだけ", async (path, method, methods) => {
  const res = await preflight(path, method, web, allowedEnv, "authorization, content-type");
  expect(res.status).toBe(204);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toBe("authorization,content-type");
  expect(res.headers.get("Access-Control-Allow-Methods")).toBe(methods);
});

it.each<[string, string]>([
  [`/v1/tasks/${taskId}`, "PATCH"], [`/v1/tasks/${taskId}`, "DELETE"], [`/v1/tasks/${taskId}/decompose`, "POST"],
  [`/v1/tasks/${taskId}/nodes`, "POST"], [`/v1/nodes/${taskId}`, "PATCH"], [`/v1/nodes/${taskId}`, "DELETE"],
  [`/v1/tasks/${taskId}`, "GET"], ["/v1/tasks/actuals", "GET"], ["/v1/tasks", "PATCH"], ["/v1/tasks", "DELETE"],
  ["/v1/tasks/estimate", "GET"], ["/v1/task-kinds", "POST"], ["/v1/condition/today", "PUT"],
  ["/v1/condition", "GET"], ["/v1/condition/2026-12-11", "PUT"], ["/v1/task-weights", "GET"],
  [`/v1/steps/${taskId}`, "PATCH"], ["/v1/me", "GET"],
])("WEB の Origin から %s への %s のプリフライトは通らない", async (path, method) => {
  const res = await preflight(path, method, web);
  expect(res.status).toBe(401);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
});

it.each<[string, object]>([
  [web + ".other", allowedEnv], [httpWeb, allowedEnv], [web, env],
])("許可していない Origin %s の GET・POST のプリフライトは通らない", async (origin, environment) => {
  for (const method of ["GET", "POST"]) {
    const res = await preflight("/v1/tasks", method, origin, environment);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  }
});

it("WEB の GET は本人のタスクを読め、Origin なし（iOS）の応答は CORS の見出しなしで同じ", async () => {
  fakeDb();
  const fromWeb = await authed("GET", "/v1/tasks", web);
  const fromApp = await authed("GET", "/v1/tasks");
  expect(fromWeb.status).toBe(200);
  expect(fromWeb.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(fromApp.status).toBe(200);
  expect(fromApp.headers.get("Access-Control-Allow-Origin")).toBeNull();
  expect(await fromWeb.json()).toEqual(await fromApp.json());
});

it("WEB から本人の類型の表と今日の目安を読め、応答に CORS の見出しが付く", async () => {
  fakeDb();
  const kinds = await authed("GET", "/v1/task-kinds", web);
  const today = await authed("GET", "/v1/condition/today", web);
  expect(kinds.status).toBe(200);
  expect(kinds.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(today.status).toBe(200);
  expect(today.headers.get("Access-Control-Allow-Origin")).toBe(web);
});

it("未認証の GET は 401 のまま、許可した Origin には読める形で返す", async () => {
  const res = await app.request("/v1/tasks", { headers: { Origin: web } }, allowedEnv);
  expect(res.status).toBe(401);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
});

it("WEB からの POST は、断られる 4xx の応答にも CORS の見出しが付き、WEB がエラーを読める", async () => {
  fakeDb();
  for (const path of ["/v1/tasks", "/v1/tasks/estimate"]) {
    const res = await app.request(path, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, Origin: web, "Content-Type": "application/json" },
      body: "{}",
    }, allowedEnv);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  }
});

it("WEB の Origin を付けた DELETE の応答に CORS の見出しを付けず、iOS の DELETE は変わらない", async () => {
  const db = fakeDb();
  const fromWeb = await authed("DELETE", `/v1/tasks/${taskId}`, web);
  expect(fromWeb.headers.get("Access-Control-Allow-Origin")).toBeNull();
  const fromApp = await authed("DELETE", `/v1/tasks/${taskId}`);
  expect(fromApp.status).toBe(204);
  expect(fromApp.headers.get("Access-Control-Allow-Origin")).toBeNull();
  expect(db.mock.calls.map(([url, init]) => `${String(init.method)} ${url.searchParams.get("select") ?? ""}`))
    .toEqual(["DELETE ", "GET status", "GET id,planned_at", "DELETE ", "GET status", "GET id,planned_at"]);
});
