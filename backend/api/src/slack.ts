import { z } from "zod";
import type { Env } from "./env";
import { HttpError } from "./http";

const api = "https://slack.com/api/";
const encoder = new TextEncoder();
const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const field = z.string().min(1);

export async function slackConfig(env: Env) {
  const { SLACK_CLIENT_ID: id, SLACK_CLIENT_SECRET: secret, SLACK_TOKEN_KEY: encoded } = env;
  if (!id || !secret || !encoded) throw new HttpError(503, "slack_not_configured");
  try {
    const bytes = decode(encoded);
    if (bytes.length !== 32) throw new Error();
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { id, secret, key };
  } catch {
    throw new HttpError(503, "slack_not_configured");
  }
}
export type SlackConfig = Awaited<ReturnType<typeof slackConfig>>;

export function authorizationUrl(clientId: string, redirectUri: string, state: string) {
  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, state, scope: "chat:write,channels:read,groups:read",
  }).toString();
  return url.href;
}

/** Slack の 429。待って再送はせず、秒数を呼び出し元に返す（AC-2-13）。 */
export class SlackRateLimited extends HttpError {
  constructor(readonly retryAfter: number) {
    super(429, "slack_rate_limited");
  }
}

// Slack がトークンの失効・Bot の取り外しを示すときの error。接続を無効にして再接続を待つ（AC-2-15）。
const revokedErrors = new Set(["token_revoked", "token_expired", "invalid_auth", "account_inactive", "not_authed"]);

// 導入（oauth.v2.access）で Slack が断った理由。画面で「どこを直せばよいか」を出し分けるため、3つの種類にまとめて返す。
const oauthErrors = new Map([
  ["bad_redirect_uri", "slack_redirect_mismatch"],
  ["oauth_authorization_url_mismatch", "slack_redirect_mismatch"],
  ["invalid_code", "slack_code_expired"],
  ["code_already_used", "slack_code_expired"],
  ["code_expired", "slack_code_expired"],
  ["invalid_client_id", "slack_app_misconfigured"],
  ["bad_client_secret", "slack_app_misconfigured"],
  ["invalid_client", "slack_app_misconfigured"],
]);

function retryAfter(header: string | null) {
  const seconds = Number(header);
  return Number.isInteger(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 60;
}

async function slackRequest(url: URL, init: RequestInit, posting = false): Promise<unknown> {
  const unavailable = () => new HttpError(502, posting ? "slack_delivery_unknown" : "slack_unavailable");
  const response = await fetch(url.href, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) })
    .catch(() => { throw unavailable(); });
  if (response.status >= 500) throw unavailable();
  if (response.status === 429) throw new SlackRateLimited(retryAfter(response.headers.get("Retry-After")));
  if (!response.ok) throw new HttpError(502, "slack_request_failed");
  const body: unknown = await response.json().catch(() => { throw unavailable(); });
  const status = z.object({ ok: z.boolean(), error: z.string().optional() }).safeParse(body);
  if (!status.success) throw unavailable();
  if (!status.data.ok) {
    const error = status.data.error ?? "";
    if (revokedErrors.has(error)) throw new HttpError(409, "slack_reconnect_required");
    throw new HttpError(502, oauthErrors.get(error) ?? "slack_request_failed");
  }
  return body;
}

export async function exchange(config: SlackConfig, code: string, redirectUri: string) {
  const grant = z.object({ token_type: z.literal("bot"), team: z.object({ id: field, name: field }),
    bot_user_id: field, access_token: field }).parse(await slackRequest(new URL("oauth.v2.access", api), {
    method: "POST", headers: { Authorization: `Basic ${btoa(`${config.id}:${config.secret}`)}` },
    body: new URLSearchParams({ code, redirect_uri: redirectUri }),
  }));
  const identity = z.object({ team_id: field, user_id: field }).parse(await slackRequest(new URL("auth.test", api), {
    method: "POST", headers: { Authorization: `Bearer ${grant.access_token}` },
  }));
  if (identity.team_id !== grant.team.id || identity.user_id !== grant.bot_user_id) {
    throw new HttpError(502, "slack_identity_mismatch");
  }
  return grant;
}

const credential = z.object({ workspaceId: field, token: field });
const algorithm = (groupId: string, iv: Uint8Array<ArrayBuffer>) =>
  ({ name: "AES-GCM", iv, additionalData: encoder.encode(`slack:${groupId.toLowerCase()}`) });

export async function encryptToken(key: CryptoKey, groupId: string, value: z.infer<typeof credential>) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(algorithm(groupId, iv), key, encoder.encode(JSON.stringify(value)));
  return `${encode(iv)}.${encode(new Uint8Array(cipher))}`;
}

export async function decryptToken(key: CryptoKey, groupId: string, value: string) {
  const [iv, cipher] = value.split(".");
  if (!iv || !cipher) throw new HttpError(502, "invalid_slack_token");
  try {
    const plain = await crypto.subtle.decrypt(algorithm(groupId, decode(iv)), key, decode(cipher));
    return credential.parse(JSON.parse(new TextDecoder().decode(plain)));
  } catch {
    throw new HttpError(502, "invalid_slack_token");
  }
}

export const channelId = z.string().regex(/^[CG][A-Z0-9]+$/u);
const channel = z.object({ id: channelId, name: field });
const page = z.object({ channels: channel.array(), response_metadata: z.object({ next_cursor: z.string().optional() }).optional() });
export async function channels(token: string) {
  const result: z.infer<typeof channel>[] = [];
  const url = new URL("users.conversations", api);
  url.search = new URLSearchParams({ types: "public_channel,private_channel", exclude_archived: "true", limit: "200" }).toString();
  const cursors = new Set<string>();
  for (;;) {
    const data = page.parse(await slackRequest(url, { headers: { Authorization: `Bearer ${token}` } }));
    result.push(...data.channels);
    const next = data.response_metadata?.next_cursor;
    if (!next) return result;
    if (cursors.has(next)) throw new HttpError(502, "invalid_slack_cursor");
    cursors.add(next);
    url.searchParams.set("cursor", next);
  }
}

export async function postMessage(token: string, channel: string, text: string) {
  await slackRequest(new URL("chat.postMessage", api), {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ channel, text, mrkdwn: false, unfurl_links: false, unfurl_media: false }),
  }, true);
}

/** 解除したトークンを Slack 側でも失効させる。 */
export async function revoke(token: string) {
  await slackRequest(new URL("auth.revoke", api), { method: "POST", headers: { Authorization: `Bearer ${token}` } });
}

/**
 * Slack の制御文字を無害にする。`<!channel>`・`<!here>`・`<@U…>`・`<url|文字>` は `<` `>` で囲むので、
 * Slack の仕様どおり `&` `<` `>` を実体参照にすれば、`mrkdwn: false` に頼らずに文字のまま出る。
 */
export function escapeText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** 流れB の本文。送り主は Bot なので、本人の表示名を前に付ける（§3.2.6 の〔案〕）。 */
export function memberMessage(displayName: string, text: string) {
  const name = displayName.trim() || "メンバー";
  return `${escapeText(name)} さんからの連絡（ブッチングから送信）\n${escapeText(text)}`;
}

// 流れA の文面（AC-2-08、13:25 の決定）。「会議の参加は厳しいかも」と段階だけで、受けるのは low だけ。
// 段階の言葉は WEB のコンディション画面（apps/butchingu/web/src/conditions.ts）の low と同じ。
// 会議名・回復の見込み・軸・数値は入れない（docs/rebuild/butchingu/05_slack-connect.md）。
export function conditionNoticeText(displayName: string, level: "low") {
  z.literal("low").parse(level);
  return `${escapeText(displayName)}さんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。`;
}
