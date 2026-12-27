import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { Db } from "../db";
import type { Env } from "../env";
import { sha256Hex } from "../hash";
import { authorizePage, connectedPage, PAIRING_INPUT_LIMIT, problemPage } from "./oauth-page";
import { logOauthRequest, type OauthRequestEntry } from "../upstream-log";

export const MCP_PATH = "/mcp";
export const linkClient = z.enum(["claude", "muse", "dot", "grok_bot", "claude_code", "codex", "grok_build", "other"]);
export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
const SCOPE = "schedule";
const CONTEXT_SCOPE = "context";
export const FULL_SCOPE = `${SCOPE} ${CONTEXT_SCOPE}`;
const GRANTED_SCOPES = new Set([SCOPE, FULL_SCOPE]);
const CONSENT_REQUEST_SCOPES = new Set([SCOPE, CONTEXT_SCOPE, "prep", "offline_access"]);
const ACCESS_TTL_SECONDS = 3600;
const MAX_FORM_BYTES = 16 * 1024;
const CLIENT_DOCUMENT_BYTES = 10 * 1024;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
};

export const resourceUrl = (origin: string) => origin + MCP_PATH;
export const resourceMetadataUrl = (origin: string) => origin + RESOURCE_METADATA_PATH + MCP_PATH;

function publicDb(env: Env, failureLog: "upstream" | "oauth_request"): Db {
  return new Db(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, undefined, undefined, failureLog);
}

/** 推測できない 256 ビットの値。印をつけて、どの種類のトークンかを見分けられるようにする。 */
export function newSecret(prefix: "fma_" | "fmr_" | "fmc_"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return prefix + base64Url(bytes);
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/[+/]/g, (char) => (char === "+" ? "-" : "_")).replace(/=+$/, "");
}

async function sha256Base64Url(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

export const pkceChallenge = sha256Base64Url;

async function authorizationCode(secret: string, requestId: string, pairing: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = encoder.encode(`fm-oauth-code:v2:${requestId.toLowerCase()}:${pairing}`);
  const signature = await crypto.subtle.sign("HMAC", key, message);
  return "fmc_" + base64Url(new Uint8Array(signature));
}

/** 接続元ごとの回数制限。越えたら false。 */
async function withinLimit(c: Context<AppEnv>, action: string): Promise<boolean> {
  const caller = c.req.header("CF-Connecting-IP") ?? "unknown";
  const { success } = await c.env.OAUTH_LIMITER.limit({ key: `${action}:${caller}` });
  return success;
}

function protectedResourceMetadata(origin: string) {
  return {
    resource: resourceUrl(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE, CONTEXT_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "FELSMATA の今後の作業予定とタスクの読み取り、Inbox への候補の追加。許可した接続だけが、暮らし・進め方の候補と下準備を渡せます。健康の数値や通話の内容は渡しません。",
  };
}

function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE, CONTEXT_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

/** https か、手元（loopback）の http だけ。断片・利用者情報つきは受けない。 */
export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500 || !URL.canParse(value)) return false;
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return (url.protocol === "https:" || loopback) && url.hash === "" && url.username === "" && url.password === "";
}

const CSP_HOST_PART = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i;

function formRedirect(uri: string): URL | null {
  if (!validRedirectUri(uri)) return null;
  const redirect = new URL(uri);
  return CSP_HOST_PART.test(redirect.hostname) ? redirect : null;
}

function displayName(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 80);
}

interface Client {
  id: string;
  name: string;
  redirectUris: string[];
  native?: boolean;
}

function registeredRedirect(client: Client, requested: string): boolean {
  if (client.redirectUris.includes(requested)) return true;
  if (!client.native) return false;
  const withoutListenerPort = requested.replace(/^(http:\/\/127\.0\.0\.1):[1-9]\d{0,4}(?=\/)/u, "$1");
  return withoutListenerPort !== requested && client.redirectUris.includes(withoutListenerPort);
}

const registeredClient = z.object({ client_name: z.string(), redirect_uris: z.array(z.string()) }).nullable();
const clientDocument = z.object({
  client_id: z.string(),
  client_name: z.string().min(1).max(200),
  application_type: z.string().optional(),
  redirect_uris: z.array(z.string()).min(1).max(10),
});

/** クライアント ID メタデータ文書。https でパスを持つ URL だけを、小さく・短時間で取りに行く。 */
async function documentClient(clientId: string): Promise<Client | null> {
  if (clientId.length > 500 || !URL.canParse(clientId)) return null;
  const url = new URL(clientId);
  const literalHost = /^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[") || url.hostname === "localhost";
  if (url.protocol !== "https:" || url.pathname === "/" || url.hash !== "" || url.username !== "" || literalHost) return null;
  const response = await fetch(url, {
    redirect: "manual", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const text = await response.text();
  if (text.length > CLIENT_DOCUMENT_BYTES) return null;
  const json: unknown = JSON.parse(text.length > 0 ? text : "null");
  const parsed = clientDocument.safeParse(json);
  if (!parsed.success || parsed.data.client_id !== clientId) return null;
  const accepted = parsed.data.redirect_uris.filter(validRedirectUri);
  if (!accepted.length) return null;
  return {
    id: clientId, name: displayName(parsed.data.client_name) || url.hostname,
    redirectUris: accepted, native: parsed.data.application_type === "native",
  };
}

function clientKind(clientId: string): "document" | "registered" | "unknown" {
  if (clientId.startsWith("https://")) return "document";
  return /^fmcl_[A-Za-z0-9_-]{20,64}$/.test(clientId) ? "registered" : "unknown";
}

async function resolveClient(db: Db, clientId: string | undefined): Promise<Client | null> {
  if (!clientId) return null;
  const kind = clientKind(clientId);
  if (kind === "document") return documentClient(clientId).catch(() => null);
  if (kind === "unknown") return null;
  const row = await db.rpc("fm_oauth_client", { p_client_id: clientId }, registeredClient);
  return row ? { id: clientId, name: row.client_name, redirectUris: row.redirect_uris } : null;
}

/** 正しい MCP サーバーを指していれば true。末尾の / と、スキームとホストの大文字小文字は許す。 */
function sameResource(value: string, origin: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return `${url.origin}${url.pathname.replace(/\/$/, "")}` === resourceUrl(origin) && url.search === "" && url.hash === "";
}

function redirectWith(target: string, params: Record<string, string | null>, status: 302 | 303 = 302): Response {
  const url = new URL(target);
  for (const [key, value] of Object.entries(params)) if (value !== null) url.searchParams.set(key, value);
  return new Response(null, {
    status, headers: { Location: url.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  const text = await request.text();
  return text.length > MAX_FORM_BYTES ? null : new URLSearchParams(text);
}

type OauthOutcome = Omit<OauthRequestEntry, "route" | "status"> & { response: Response };
type OauthError = NonNullable<OauthRequestEntry["error"]>;

function observed(route: OauthRequestEntry["route"], handle: (c: Context<AppEnv>, db: Db) => Promise<OauthOutcome>) {
  return async (c: Context<AppEnv>) => {
    let entry: OauthRequestEntry = { route, status: 500, result: "error", error: "server_error" };
    try {
      const { response, ...facts } = await handle(c, publicDb(c.env, "oauth_request"));
      entry = { route, status: response.status, ...facts };
      return response;
    } finally {
      logOauthRequest(entry);
    }
  };
}

function failure(response: Response, error: OauthError): OauthOutcome {
  return { response, result: "error", error };
}

function tokenError(c: Context<AppEnv>, error: OauthError, status: 400 | 401 | 429 = 400, basic = false): OauthOutcome {
  return failure(c.json({ error }, status, {
    ...CORS, "Cache-Control": "no-store", Pragma: "no-cache",
    ...(basic && status === 401 ? { "WWW-Authenticate": 'Basic realm="FELSMATA"' } : {}),
  }), error);
}

/** 確認コードは紛らわしい文字（I, O, 0, 1）を使わない10文字。区切りや大小は問わない。 */
export function normalizePairingCode(input: string | undefined): string | null {
  if (!input || input.length > PAIRING_INPUT_LIMIT) return null;
  const code = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-HJ-NP-Z2-9]{10}$/.test(code) ? code : null;
}

const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newPairingCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => PAIRING_ALPHABET[byte & 31]).join("");
}

const approveResult = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), redirect_uri: z.string(), state: z.string().nullable(), repeat: z.boolean().default(false) }),
  z.object({ status: z.literal("connected"), client_name: z.string() }),
  z.object({ status: z.literal("bad_code"), client_name: z.string(), remaining: z.number().int() }),
  z.object({ status: z.literal("locked"), client_name: z.string() }),
  z.object({ status: z.literal("expired") }),
]);
const pendingRequest = z.object({
  client_name: z.string(), redirect_uri: z.string(), scope: z.string(), remaining: z.number().int(),
}).nullable();
const tokenResult = z.union([z.object({ scope: z.string() }), z.object({ error: z.literal("invalid_grant"), reason: z.string().optional() })]);

async function issueTokens(c: Context<AppEnv>, db: Db, rpc: "fm_oauth_exchange" | "fm_oauth_refresh", args: Record<string, string>): Promise<OauthOutcome> {
  const access = newSecret("fma_");
  const refresh = newSecret("fmr_");
  const result = await db.rpc(rpc, {
    ...args,
    ...(rpc === "fm_oauth_exchange"
      ? { p_access_hash: await sha256Hex(access), p_refresh_hash: await sha256Hex(refresh) }
      : { p_access_hash: await sha256Hex(access), p_new_refresh_hash: await sha256Hex(refresh) }),
  }, tokenResult);
  if ("error" in result) return { ...tokenError(c, "invalid_grant"), invalid_grant_reason: result.reason ?? "unknown" };
  if (!GRANTED_SCOPES.has(result.scope)) return tokenError(c, "invalid_grant");
  const response = c.json({
    access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: result.scope,
  }, 200, { ...CORS, "Cache-Control": "no-store", Pragma: "no-cache" });
  return { response, result: "issued" };
}

async function registerClient(c: Context<AppEnv>, db: Db): Promise<OauthOutcome> {
  if (!await withinLimit(c, "register")) return tokenError(c, "slow_down", 429);
  const body = z.object({
    redirect_uris: z.array(z.string()).min(1).max(5),
    client_name: z.string().max(200).optional(),
  }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return failure(c.json({ error: "invalid_client_metadata" }, 400, CORS), "invalid_client_metadata");
  const accepted = body.data.redirect_uris.filter(validRedirectUri);
  const counts = { redirect_uris_sent: body.data.redirect_uris.length, redirect_uris_accepted: accepted.length };
  const [first] = accepted;
  if (first === undefined) {
    return { ...failure(c.json({ error: "invalid_redirect_uri" }, 400, CORS), "invalid_redirect_uri"), ...counts };
  }
  const clientId = `fmcl_${base64Url(crypto.getRandomValues(new Uint8Array(18)))}`;
  const name = displayName(body.data.client_name ?? "") || new URL(first).hostname;
  await db.rpc("fm_oauth_register_client", {
    p_client_id: clientId, p_client_name: name, p_redirect_uris: accepted,
  }, z.unknown());
  const response = c.json({
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: accepted,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, 201, CORS);
  return { response, result: "registered", ...counts };
}

async function getAuthorization(c: Context<AppEnv>, db: Db): Promise<OauthOutcome> {
  const origin = new URL(c.req.url).origin;
  const query = c.req.query();
  const client = await resolveClient(db, query.client_id);
  const redirectUri = query.redirect_uri ?? "";
  const redirect = formRedirect(redirectUri);
  const scopes = (query.scope ?? FULL_SCOPE).split(" ").filter(Boolean);
  const facts = {
    client_kind: clientKind(query.client_id ?? ""), resource_param: query.resource !== undefined,
    offline_access: scopes.includes("offline_access"),
  };
  if (!client || !redirect || !registeredRedirect(client, redirectUri)) {
    return { ...failure(problemPage("request"), "unknown_client_or_redirect"), ...facts };
  }
  const state = query.state ?? null;
  const fail = (error: OauthError) => ({ ...failure(redirectWith(redirectUri, { error, state, iss: origin }), error), ...facts });
  if (state !== null && state.length > 1024) return fail("invalid_request");
  if (query.response_type !== "code") return fail("unsupported_response_type");
  if (query.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(query.code_challenge ?? "")) {
    return fail("invalid_request");
  }
  if (query.resource !== undefined && !sameResource(query.resource, origin)) return fail("invalid_target");
  if (!scopes.every((scope) => CONSENT_REQUEST_SCOPES.has(scope))) return fail("invalid_scope");
  const scope = scopes.includes(CONTEXT_SCOPE) ? FULL_SCOPE : SCOPE;
  const request = await db.rpc("fm_oauth_begin", {
    p_client_id: client.id, p_client_name: client.name, p_redirect_uri: redirectUri,
    p_challenge: query.code_challenge, p_state: state, p_scope: scope,
  }, z.uuid());
  const response = authorizePage({ clientName: client.name, redirect, request, writesContext: scope === FULL_SCOPE });
  return { response, result: "page", ...facts };
}

async function postAuthorization(c: Context<AppEnv>, db: Db): Promise<OauthOutcome> {
  const origin = new URL(c.req.url).origin;
  const form = await readForm(c.req.raw);
  const request = z.uuid().safeParse(form?.get("request"));
  const action = form?.get("action");
  if (!form || !request.success || (action !== "approve" && action !== "deny")) return failure(problemPage("request"), "bad_form");
  if (action === "deny") {
    const denied = await db.rpc("fm_oauth_deny", { p_request: request.data },
      z.object({ redirect_uri: z.string(), state: z.string().nullable() }).nullable());
    if (!denied) return failure(problemPage("expired"), "expired");
    return { response: redirectWith(denied.redirect_uri, { error: "access_denied", state: denied.state, iss: origin }, 303), result: "denied" };
  }
  const pending = await db.rpc("fm_oauth_request", { p_request: request.data }, pendingRequest);
  if (!pending) return failure(problemPage("expired"), "expired");
  const redirect = formRedirect(pending.redirect_uri);
  if (!redirect) return failure(problemPage("request"), "unknown_client_or_redirect");
  const page = { clientName: pending.client_name, redirect, request: request.data, writesContext: pending.scope === FULL_SCOPE };
  if (!await withinLimit(c, "approve")) return failure(authorizePage({ ...page, problem: "busy" }), "busy");
  const hmacKey = c.env.OAUTH_CODE_HMAC_KEY;
  if (!hmacKey || hmacKey.length < 32) {
    return failure(c.json({ error: "server_error" }, 500, { "Cache-Control": "no-store" }), "server_error");
  }
  const pairing = normalizePairingCode(form.get("code") ?? undefined);
  const code = pairing === null ? newSecret("fmc_") : await authorizationCode(hmacKey, request.data, pairing);
  const result = await db.rpc("fm_oauth_approve", {
    p_request: request.data,
    p_pairing_hash: await sha256Hex(pairing ?? "-"),
    p_code_hash: await sha256Hex(code),
  }, approveResult);
  switch (result.status) {
    case "ok":
      return { response: redirectWith(result.redirect_uri, { code, state: result.state, iss: origin }, 303),
        result: result.repeat ? "approved_again" : "approved" };
    case "connected":
      return { response: connectedPage(result.client_name), result: "connected" };
    case "bad_code":
      return failure(authorizePage({ ...page, problem: "code", remaining: result.remaining }), "bad_code");
    case "locked":
      return failure(problemPage("locked", result.client_name), "locked");
    case "expired":
      return failure(problemPage("expired"), "expired");
  }
}

function basicClientId(header: string): string | null {
  const encoded = /^Basic[ \t]+([A-Za-z0-9+/]+={0,2})$/i.exec(header)?.[1];
  if (!encoded) return null;
  try {
    const credentials = atob(encoded);
    const separator = credentials.indexOf(":");
    if (separator < 1 || credentials.startsWith("https://") || /%(?![a-fA-F0-9]{2})/.test(credentials)) return null;
    const id = decodeURIComponent(credentials.slice(0, separator).replace(/\+/g, " "));
    return /^[ -~]{1,500}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

async function exchange(c: Context<AppEnv>, db: Db, form: URLSearchParams, clientId: string): Promise<OauthOutcome> {
  switch (form.get("grant_type")) {
    case "authorization_code": {
      const code = form.get("code") ?? "";
      const verifier = form.get("code_verifier") ?? "";
      if (!code.startsWith("fmc_") || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return tokenError(c, "invalid_grant");
      return issueTokens(c, db, "fm_oauth_exchange", {
        p_code_hash: await sha256Hex(code),
        p_client_id: clientId,
        p_redirect_uri: form.get("redirect_uri") ?? "",
        p_challenge: await pkceChallenge(verifier),
      });
    }
    case "refresh_token": {
      const refresh = form.get("refresh_token") ?? "";
      if (!refresh.startsWith("fmr_")) return tokenError(c, "invalid_grant");
      return issueTokens(c, db, "fm_oauth_refresh", { p_refresh_hash: await sha256Hex(refresh), p_client_id: clientId });
    }
    default:
      return tokenError(c, "unsupported_grant_type");
  }
}

async function token(c: Context<AppEnv>, db: Db): Promise<OauthOutcome> {
  const header = c.req.header("Authorization");
  const basic = header !== undefined && /^Basic(?:[ \t]|$)/i.test(header);
  const headerFacts = {
    authorization_header: header !== undefined,
    authorization_scheme: header === undefined ? undefined : basic ? "basic" as const : "other" as const,
  };
  if (!await withinLimit(c, "token")) return { ...tokenError(c, "slow_down", 429), ...headerFacts };
  const form = await readForm(c.req.raw);
  if (!form) return { ...tokenError(c, "invalid_request"), ...headerFacts };
  const formId = form.get("client_id");
  const clientId = basic ? basicClientId(header) : formId;
  const grant = form.get("grant_type");
  const facts = {
    ...headerFacts, client_id_in_form: form.has("client_id"), client_kind: clientKind(clientId ?? ""),
    grant_type: grant === "authorization_code" || grant === "refresh_token" ? grant : grant === null ? undefined : "other",
    resource_param: form.has("resource"), offline_access: form.get("scope")?.split(" ").includes("offline_access") === true,
  } satisfies Partial<OauthRequestEntry>;
  if (basic && (!clientId || (formId !== null && formId !== clientId))) {
    return { ...tokenError(c, "invalid_client", 401, true), ...facts };
  }
  const resource = form.get("resource");
  if (resource !== null && !sameResource(resource, new URL(c.req.url).origin)) return { ...tokenError(c, "invalid_target"), ...facts };
  if (!clientId) return { ...tokenError(c, "invalid_client", 401), ...facts };
  const outcome = await exchange(c, db, form, clientId);
  return { ...outcome, ...facts };
}

export const oauth = new Hono<AppEnv>()
  .use("/.well-known/*", async (c, next) => {
    if (c.req.query("k") !== undefined) return c.notFound();
    await next();
  })
  .options("/.well-known/*", (c) => c.body(null, 204, CORS))
  .options("/oauth/*", (c) => c.body(null, 204, CORS))
  .get(RESOURCE_METADATA_PATH, (c) => c.json(protectedResourceMetadata(new URL(c.req.url).origin), 200, CORS))
  .get(RESOURCE_METADATA_PATH + MCP_PATH, (c) => c.json(protectedResourceMetadata(new URL(c.req.url).origin), 200, CORS))
  .get("/.well-known/oauth-authorization-server", (c) => c.json(authorizationServerMetadata(new URL(c.req.url).origin), 200, CORS))
  .post("/oauth/register", observed("register", registerClient))
  .get("/oauth/authorize", observed("authorize_get", getAuthorization))
  .post("/oauth/authorize", observed("authorize_post", postAuthorization))
  .post("/oauth/token", observed("token", token))
  .post("/oauth/revoke", async (c) => {
    if (!await withinLimit(c, "revoke")) return tokenError(c, "slow_down", 429).response;
    const token = (await readForm(c.req.raw))?.get("token") ?? "";
    if (/^fm[ar]_/.test(token)) await publicDb(c.env, "upstream").rpc("fm_oauth_revoke", { p_token_hash: await sha256Hex(token) }, z.unknown());
    return c.body(null, 200, { ...CORS, "Cache-Control": "no-store" });
  });
