import { z } from "zod";
import type { Env } from "./env";
import { HttpError } from "./http";
import { conditionRow, type ConditionLevel } from "./models";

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

async function slackRequest(url: URL, init: RequestInit, posting = false): Promise<unknown> {
  const unavailable = () => new HttpError(502, posting ? "slack_delivery_unknown" : "slack_unavailable");
  const response = await fetch(url.href, { ...init, redirect: "error", signal: AbortSignal.timeout(10000) })
    .catch(() => { throw unavailable(); });
  if (response.status >= 500) throw unavailable();
  if (!response.ok) throw new HttpError(502, "slack_request_failed");
  const body: unknown = await response.json().catch(() => { throw unavailable(); });
  const status = z.object({ ok: z.boolean() }).safeParse(body);
  if (!status.success) throw unavailable();
  if (!status.data.ok) throw new HttpError(502, "slack_request_failed");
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

// 段階の言葉は WEB のコンディション画面（apps/butchingu/web/src/conditions.ts）と同じ。
const levelLabels: Record<ConditionLevel, string> = { good: "余裕あり", steady: "いつもどおり", low: "余裕は少なめ" };

// 流れA の文面。会議名・回復の見込み・軸・数値は入れない（docs/rebuild/butchingu/05_slack-connect.md）。
export function conditionNoticeText(displayName: string, level: ConditionLevel) {
  const label = levelLabels[conditionRow.shape.level.parse(level)];
  return `${displayName}さんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『${label}』です。`;
}
