import type { ExecutionContext } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, vi } from "vitest";
import { app } from "../../src/index";

export const env = {
  SUPABASE_URL: "https://db.example.invalid", SUPABASE_PUBLISHABLE_KEY: "publishable", TIME_ZONE: "Asia/Tokyo",
  GROUP_LIMITER: { limit: () => Promise.resolve({ success: true }) },
};
export const web = "https://web.example.invalid";
export const userId = crypto.randomUUID();
const { privateKey, publicKey } = await generateKeyPair("ES256");
const jwks = { keys: [{ ...await exportJWK(publicKey), kid: "local", alg: "ES256" }] };
const jwt = await new SignJWT({ role: "authenticated" }).setSubject(userId)
  .setIssuer(`${env.SUPABASE_URL}/auth/v1`).setAudience("authenticated")
  .setProtectedHeader({ alg: "ES256", kid: "local" }).setExpirationTime("5m").sign(privateKey);

export function fakeDb(data: unknown = [], status = 200) {
  const db = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe(env.SUPABASE_URL);
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${jwt}`);
    const body: unknown = data instanceof Map ? data.get(url.pathname.replace("/rest/v1/", "")) : data;
    return status === 204 ? new Response(null, { status }) : Response.json(body, { status });
  });
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit) => {
    const url = new URL(input);
    return Promise.resolve(url.pathname === "/auth/v1/.well-known/jwks.json" ? Response.json(jwks) : db(url, init));
  });
  return db;
}

export function background() {
  const waits: Promise<unknown>[] = [];
  const ctx: ExecutionContext = {
    waitUntil: promise => { waits.push(promise); }, passThroughOnException: () => undefined, props: {},
  };
  return { ctx, waits, finish: () => Promise.all(waits) };
}

export function request(method: string, path: string, body?: object | string,
    options: { bindings?: object; origin?: string; ctx?: ExecutionContext } = {}) {
  return app.request(path, {
    method, headers: { ...(options.origin ? { Origin: options.origin } : {}), Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }, { ...env, ...options.bindings }, options.ctx);
}
