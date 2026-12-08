import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { app } from "../src/index";
import { pkceChallenge } from "../src/oauth";
import { FakeMcpDb, fakeFetch, SUPABASE_URL } from "./fake-mcp-db";

const ORIGIN = "https://api.felsmata.test";
const REDIRECT = "https://muse.example/oauth/callback";
// RFC 7636 付録 B の組。
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const PAIRING = "ABCDE23456";

let db: FakeMcpDb;
let allowed: boolean;
const env = () => ({
  SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: "publishable", TIME_ZONE: "Asia/Tokyo",
  OAUTH_LIMITER: { limit: () => Promise.resolve({ success: allowed }) },
}) satisfies Partial<Env>;

beforeEach(() => {
  db = new FakeMcpDb();
  allowed = true;
  vi.stubGlobal("fetch", fakeFetch(db));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const call = (path: string, init: RequestInit = {}) => app.request(`${ORIGIN}${path}`, init, env());
const form = (path: string, fields: Record<string, string>) => call(path, {
  method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString(),
});

async function register(): Promise<string> {
  const response = await call("/oauth/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Muse", redirect_uris: [REDIRECT], application_type: "web" }),
  });
  expect(response.status).toBe(201);
  const body: { client_id: string; token_endpoint_auth_method: string } = await response.json();
  expect(body.token_endpoint_auth_method).toBe("none");
  return body.client_id;
}

function authorizeQuery(clientId: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: CHALLENGE,
    code_challenge_method: "S256", state: "xyz", scope: "prep", resource: `${ORIGIN}/mcp`, ...extra,
  }).toString();
}

async function openAuthorize(clientId: string): Promise<string> {
  const page = await call(`/oauth/authorize?${authorizeQuery(clientId)}`);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain("「Muse」");
  expect(html).toContain("muse.example");
  expect(html).toContain("心拍");
  return /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
}

async function authorizationCode(clientId: string): Promise<string> {
  db.offerPairing(PAIRING);
  const request = await openAuthorize(clientId);
  const approved = await form("/oauth/authorize", { request, code: "abcde-23456", action: "approve" });
  expect(approved.status).toBe(302);
  const location = new URL(approved.headers.get("Location") ?? "");
  expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
  expect(location.searchParams.get("state")).toBe("xyz");
  expect(location.searchParams.get("iss")).toBe(ORIGIN);
  return location.searchParams.get("code") ?? "";
}

interface Tokens { access_token: string; refresh_token: string; expires_in: number; token_type: string }

async function tokens(clientId: string): Promise<Tokens> {
  const code = await authorizationCode(clientId);
  const response = await form("/oauth/token", {
    grant_type: "authorization_code", code, code_verifier: VERIFIER, client_id: clientId, redirect_uri: REDIRECT,
    resource: `${ORIGIN}/mcp`,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return response.json();
}

function mcp(token: string | null, body: object, headers: Record<string, string> = {}) {
  return call("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("OAuth の入口", () => {
  it("PKCE の S256 は RFC 7636 の例と一致する", async () => {
    expect(await pkceChallenge(VERIFIER)).toBe(CHALLENGE);
  });

  it("未認証の MCP は 401 と、保護リソースのメタデータの場所を返す", async () => {
    const response = await mcp(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="prep"`,
    );
    const invalid = await mcp(`fma_${"x".repeat(43)}`, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("メタデータから認可サーバーと PKCE・登録の方法が分かる", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const resource: { resource: string; authorization_servers: string[] } = await (await call(path)).json();
      expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    }
    const server: Record<string, unknown> = await (await call("/.well-known/oauth-authorization-server")).json();
    expect(server).toMatchObject({
      issuer: ORIGIN, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
      registration_endpoint: `${ORIGIN}/oauth/register`, client_id_metadata_document_supported: true,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
    });
  });

  it("登録 → 認可 → トークン → 道具の一覧 → 受け取り → 返却 → 更新が通る", async () => {
    const clientId = await register();
    const issued = await tokens(clientId);
    expect(issued).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(issued.access_token).toMatch(/^fma_/);
    expect(issued.refresh_token).toMatch(/^fmr_/);

    const init = await mcp(issued.access_token, {
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "muse", version: "1" } },
    });
    const initBody: { result: { protocolVersion: string; instructions: string } } = await init.json();
    expect(initBody.result.protocolVersion).toBe("2025-06-18");
    expect(initBody.result.instructions).toContain("claim_prep_requests");
    expect((await mcp(issued.access_token, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

    const list = await mcp(issued.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" }, { "MCP-Protocol-Version": "2025-06-18" });
    const listBody: { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] } } = await list.json();
    expect(listBody.result.tools.map((tool) => tool.name)).toEqual([
      "claim_prep_requests", "complete_prep_request", "get_today_plan", "list_tasks", "get_condition_level", "add_task",
    ]);
    const text = JSON.stringify(listBody.result.tools);
    expect(text).not.toMatch(/hrv|heart|sleep_score|score"/i);

    const claimed = await mcp(issued.access_token, {
      jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "claim_prep_requests", arguments: { agent: "Muse" } },
    });
    const claimBody: { result: { content: { text: string }[]; isError: boolean } } = await claimed.json();
    expect(claimBody.result.isError).toBe(false);
    const [request] = JSON.parse(claimBody.result.content[0]?.text ?? "[]") as { id: string }[];
    expect(request?.id).toBe(db.preps[0]?.id);

    const done = await mcp(issued.access_token, {
      jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "complete_prep_request", arguments: {
        id: request?.id, summary: "要点1\u0007\n要点2", links: [{ title: "講義資料", url: "https://example.ac.jp/a.pdf" }],
        next_step: "表を1つ作る",
      } },
    });
    const doneBody: { result: { structuredContent: { status: string } } } = await done.json();
    expect(doneBody.result.structuredContent.status).toBe("done");
    expect(db.preps[0]).toMatchObject({ status: "done", result: "要点1 要点2", nextStep: "表を1つ作る" });

    const refreshed = await form("/oauth/token", { grant_type: "refresh_token", refresh_token: issued.refresh_token, client_id: clientId });
    const next: Tokens = await refreshed.json();
    expect(refreshed.status).toBe(200);
    expect(next.refresh_token).not.toBe(issued.refresh_token);
    expect((await mcp(next.access_token, { jsonrpc: "2.0", id: 5, method: "ping" })).status).toBe(200);

    const replay = await form("/oauth/token", { grant_type: "refresh_token", refresh_token: issued.refresh_token, client_id: clientId });
    expect(await replay.json()).toEqual({ error: "invalid_grant" });
    expect((await mcp(next.access_token, { jsonrpc: "2.0", id: 6, method: "ping" })).status).toBe(401);
  });

  it("PKCE の不一致では換えられず、そのコードは正しい verifier でも使えなくなる", async () => {
    const clientId = await register();
    const code = await authorizationCode(clientId);
    const exchange = (verifier: string) => form("/oauth/token", {
      grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT,
    });
    expect(await (await exchange("x".repeat(43))).json()).toEqual({ error: "invalid_grant" });
    expect(await (await exchange(VERIFIER)).json()).toEqual({ error: "invalid_grant" });
  });

  it("期限切れの認可コードは換えられない", async () => {
    const clientId = await register();
    const code = await authorizationCode(clientId);
    db.expireCodes();
    const response = await form("/oauth/token", {
      grant_type: "authorization_code", code, code_verifier: VERIFIER, client_id: clientId, redirect_uri: REDIRECT,
    });
    expect(response.status).toBe(400);
  });

  it("認可コードの再利用は拒まれ、最初に出したトークンも止まる", async () => {
    const clientId = await register();
    const code = await authorizationCode(clientId);
    const fields = { grant_type: "authorization_code", code, code_verifier: VERIFIER, client_id: clientId, redirect_uri: REDIRECT };
    const first: Tokens = await (await form("/oauth/token", fields)).json();
    expect(await (await form("/oauth/token", fields)).json()).toEqual({ error: "invalid_grant" });
    expect((await mcp(first.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  it("取り消したトークンでは MCP に届かない", async () => {
    const issued = await tokens(await register());
    expect((await form("/oauth/revoke", { token: issued.refresh_token })).status).toBe(200);
    expect((await mcp(issued.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  it("確認コードを間違えると残りの回数を示し、5回で締め出す", async () => {
    db.offerPairing(PAIRING);
    const request = await openAuthorize(await register());
    const wrong = await form("/oauth/authorize", { request, code: "ZZZZZ-ZZZZZ", action: "approve" });
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("あと4回");
    for (let attempt = 0; attempt < 4; attempt++) await form("/oauth/authorize", { request, code: "ZZZZZ-ZZZZZ", action: "approve" });
    const locked = await form("/oauth/authorize", { request, code: PAIRING, action: "approve" });
    expect(locked.status).toBe(400);
    expect(await locked.text()).toContain("回数を超えました");
  });

  it("許可しないを選ぶと access_denied で戻す", async () => {
    const request = await openAuthorize(await register());
    const denied = await form("/oauth/authorize", { request, action: "deny" });
    const location = new URL(denied.headers.get("Location") ?? "");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe("xyz");
  });

  it("登録のない戻り先には戻さず、PKCE なしや別のリソースはエラーで戻す", async () => {
    const clientId = await register();
    const unknown = await call(`/oauth/authorize?${authorizeQuery(clientId, { redirect_uri: "https://evil.example/cb" })}`);
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get("Location")).toBeNull();
    const plain = await call(`/oauth/authorize?${authorizeQuery(clientId, { code_challenge_method: "plain" })}`);
    expect(new URL(plain.headers.get("Location") ?? "").searchParams.get("error")).toBe("invalid_request");
    const other = await call(`/oauth/authorize?${authorizeQuery(clientId, { resource: "https://other.example/mcp" })}`);
    expect(new URL(other.headers.get("Location") ?? "").searchParams.get("error")).toBe("invalid_target");
  });

  it("クライアント ID メタデータ文書の client_id も受ける", async () => {
    const clientId = "https://muse.example/oauth/client.json";
    vi.stubGlobal("fetch", fakeFetch(db, (url) => url === clientId
      ? Response.json({ client_id: clientId, client_name: "Muse", redirect_uris: [REDIRECT] }) : null));
    const issued = await tokens(clientId);
    expect(issued.access_token).toMatch(/^fma_/);
  });

  it("回数制限を越えると確認コードを試させない", async () => {
    db.offerPairing(PAIRING);
    const request = await openAuthorize(await register());
    allowed = false;
    const busy = await form("/oauth/authorize", { request, code: PAIRING, action: "approve" });
    expect(await busy.text()).toContain("間隔が短すぎます");
    expect(db.calls.some((item) => item.name === "fm_oauth_approve")).toBe(false);
    expect((await form("/oauth/token", { grant_type: "refresh_token", refresh_token: "fmr_x", client_id: "c" })).status).toBe(429);
  });

  it("トークンやコードを関数の引数に生で渡さない", async () => {
    const issued = await tokens(await register());
    const sent = JSON.stringify(db.calls);
    expect(sent).not.toContain(issued.access_token);
    expect(sent).not.toContain(issued.refresh_token);
    expect(sent).not.toContain(PAIRING);
  });
});

describe("MCP の転送（Streamable HTTP）", () => {
  const modern = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const modernHeaders = (method: string, name?: string) => ({
    "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(name ? { "Mcp-Name": name } : {}),
  });

  it("要求ごとに版を名乗るクライアントにも答える", async () => {
    const { access_token: token } = await tokens(await register());
    const discover = await mcp(token, { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: modern } },
      modernHeaders("server/discover"));
    const body: { result: Record<string, unknown> } = await discover.json();
    expect(body.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    expect(body.result.supportedVersions).toContain("2026-07-28");

    const named = await mcp(token, {
      jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_tasks", arguments: {}, _meta: modern },
    }, modernHeaders("tools/call", `=?base64?${btoa("list_tasks")}?=`));
    expect(named.status).toBe(200);

    const mismatch = await mcp(token, { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: modern } },
      modernHeaders("tools/call"));
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ error: { code: -32020 } });

    const old = await mcp(token, {
      jsonrpc: "2.0", id: 4, method: "tools/list",
      params: { _meta: { ...modern, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } },
    }, { ...modernHeaders("tools/list"), "MCP-Protocol-Version": "1900-01-01" });
    expect(old.status).toBe(400);
    expect(await old.json()).toMatchObject({ error: { code: -32022, data: { requested: "1900-01-01" } } });

    const unknown = await mcp(token, { jsonrpc: "2.0", id: 5, method: "ping", params: { _meta: modern } }, modernHeaders("ping"));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: -32601 } });
  });

  it("GET と DELETE は 405、外部の Origin は 403、壊れた JSON は 400", async () => {
    expect((await call("/mcp")).status).toBe(405);
    expect((await call("/mcp", { method: "DELETE" })).status).toBe(405);
    const { access_token: token } = await tokens(await register());
    expect((await mcp(token, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { Origin: "https://evil.example" })).status).toBe(403);
    const broken = await call("/mcp", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: "{" });
    expect(broken.status).toBe(400);
    expect(await broken.json()).toMatchObject({ error: { code: -32700 } });
  });

  it("https 以外の資料の URL は受け取らず、道具のエラーとして返す", async () => {
    const { access_token: token } = await tokens(await register());
    await mcp(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "claim_prep_requests", arguments: { agent: "Muse" } } });
    const response = await mcp(token, {
      jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "complete_prep_request", arguments: {
        id: db.preps[0]?.id, summary: "要点", links: [{ title: "x", url: "javascript:alert(1)" }],
      } },
    });
    const body: { result: { isError: boolean; content: { text: string }[] } } = await response.json();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]?.text).toContain("invalid_arguments");
    expect(db.preps[0]?.status).toBe("claimed");
  });

  it("知らない道具はプロトコルのエラーにする", async () => {
    const { access_token: token } = await tokens(await register());
    const response = await mcp(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "toString" } });
    expect(await response.json()).toMatchObject({ error: { code: -32602 } });
  });
});
