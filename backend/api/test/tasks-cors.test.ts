import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import { app } from "../src/index";

const env = { SUPABASE_URL: "https://db.example.invalid", SUPABASE_PUBLISHABLE_KEY: "publishable" };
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

function preflight(path: string, method: string, origin: string, environment: object = allowedEnv) {
  return app.request(path, { method: "OPTIONS", headers: {
    Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization",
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

it("許可した Origin の GET のプリフライトだけが通り、GET 以外の方法を知らせない", async () => {
  const res = await preflight("/v1/tasks", "GET", web);
  expect(res.status).toBe(204);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(res.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toBe("authorization");
  expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET");
});

it.each<[string, string]>([
  ["/v1/tasks", "POST"], [`/v1/tasks/${taskId}`, "PATCH"], [`/v1/tasks/${taskId}`, "DELETE"],
  [`/v1/tasks/${taskId}`, "GET"], ["/v1/tasks/actuals", "GET"],
])("WEB の Origin から %s への %s のプリフライトは通らない", async (path, method) => {
  const res = await preflight(path, method, web);
  expect(res.status).toBe(401);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
});

it.each<[string, object]>([
  [web + ".other", allowedEnv], [httpWeb, allowedEnv], [web, env],
])("許可していない Origin %s の GET のプリフライトは通らない", async (origin, environment) => {
  const res = await preflight("/v1/tasks", "GET", origin, environment);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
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

it("未認証の GET は 401 のまま、許可した Origin には読める形で返す", async () => {
  const res = await app.request("/v1/tasks", { headers: { Origin: web } }, allowedEnv);
  expect(res.status).toBe(401);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
});

it("WEB の Origin を付けた DELETE の応答に CORS の見出しを付けず、iOS の DELETE は変わらない", async () => {
  const db = fakeDb();
  const fromWeb = await authed("DELETE", `/v1/tasks/${taskId}`, web);
  expect(fromWeb.headers.get("Access-Control-Allow-Origin")).toBeNull();
  const fromApp = await authed("DELETE", `/v1/tasks/${taskId}`);
  expect(fromApp.status).toBe(204);
  expect(fromApp.headers.get("Access-Control-Allow-Origin")).toBeNull();
  expect(db).toHaveBeenCalledTimes(2);
});
