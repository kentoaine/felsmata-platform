import { z } from "zod";
import { connectorFetch, ConnectorRateLimited, memberMessage, type MessageActions, type OAuthConnector, type Target } from "./connector";
import type { Env } from "../env";
import { HttpError } from "../http";

const api = "https://slack.com/api/";
const encoder = new TextEncoder();
const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const field = z.string().min(1);

export const slackUserId = z.string().regex(/^[UW][A-Z0-9]{1,63}$/u);
export const slackButton = z.enum(["meeting_ack", "meeting_alternative", "task_accept", "task_decline"]);
export type SlackAction = { workspaceId: string; channelId: string; userId: string } & (
  | { action: "command" }
  | { action: z.infer<typeof slackButton>; reference: string; actionAt: string }
);
export const slackResult = z.union([
  z.strictObject({ status: z.enum(["link", "connected"]), group_id: z.uuid() }),
  z.strictObject({ status: z.enum(["attending", "async", "accepted", "declined", "unavailable"]) }),
]);

export async function verifiedSlackBody(env: Env, request: Request) {
  const secret = env.SLACK_SIGNING_SECRET;
  if (!secret?.trim()) throw new HttpError(503, "slack_not_configured");
  const timestamp = request.headers.get("x-slack-request-timestamp") ?? "";
  const signature = request.headers.get("x-slack-signature") ?? "";
  if (!/^\d{10}$/u.test(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300 ||
      !/^v0=[0-9a-f]{64}$/u.test(signature)) throw new HttpError(401, "slack_invalid_signature");
  const raw = new Uint8Array(await request.arrayBuffer());
  const prefix = encoder.encode(`v0:${timestamp}:`);
  const signed = new Uint8Array(prefix.length + raw.length);
  signed.set(prefix);
  signed.set(raw, prefix.length);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(signature.slice(3).match(/../gu) ?? [], pair => parseInt(pair, 16));
  if (!await crypto.subtle.verify("HMAC", key, bytes, signed)) throw new HttpError(401, "slack_invalid_signature");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(raw);
  } catch {
    throw new HttpError(400, "invalid_input");
  }
}

async function slackConfig(env: Env) {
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
type SlackConfig = Awaited<ReturnType<typeof slackConfig>>;

function authorizationUrl(clientId: string, redirectUri: string, state: string) {
  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, state, scope: "chat:write,channels:read,groups:read,commands",
  }).toString();
  return url.href;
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
  const response = await connectorFetch("slack", url.href, init, posting);
  if (response.status === 429) throw new ConnectorRateLimited("slack", retryAfter(response.headers.get("Retry-After")));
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

async function authTest(token: string) {
  return z.object({ team_id: field, user_id: field }).parse(await slackRequest(new URL("auth.test", api), {
    method: "POST", headers: { Authorization: `Bearer ${token}` },
  }));
}

async function exchange(config: SlackConfig, code: string, redirectUri: string) {
  const grant = z.object({ token_type: z.literal("bot"), team: z.object({ id: field, name: field }),
    bot_user_id: field, access_token: field }).parse(await slackRequest(new URL("oauth.v2.access", api), {
    method: "POST", headers: { Authorization: `Basic ${btoa(`${config.id}:${config.secret}`)}` },
    body: new URLSearchParams({ code, redirect_uri: redirectUri }),
  }));
  const identity = await authTest(grant.access_token);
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

async function workspaceToken(key: CryptoKey, groupId: string, workspaceId: string, cipher: string) {
  const stored = await decryptToken(key, groupId, cipher);
  if (stored.workspaceId !== workspaceId) throw new HttpError(502, "invalid_slack_token");
  return stored.token;
}

export const slackEventTargets = z.array(z.strictObject({
  group_id: z.uuid(), revision: z.int().positive(), token_cipher: field,
}));

export async function revokedSlackTargets(env: Env, workspaceId: string, targets: z.infer<typeof slackEventTargets>) {
  if (!targets.length) return [];
  const { key } = await slackConfig(env);
  const results = await Promise.all(targets.map(async ({ group_id, revision, token_cipher }) => {
    const token = await workspaceToken(key, group_id, workspaceId, token_cipher);
    try {
      const identity = await authTest(token);
      if (identity.team_id !== workspaceId) throw new HttpError(502, "slack_identity_mismatch");
      return null;
    } catch (error) {
      if (error instanceof HttpError && error.code === "slack_reconnect_required") return { group_id, revision };
      throw error;
    }
  }));
  return results.filter(result => result !== null);
}

export const slackChannelId = z.string().regex(/^[CG][A-Z0-9]+$/u);
const channel = z.object({ id: slackChannelId, name: field });
const page = z.object({ channels: channel.array(), response_metadata: z.object({ next_cursor: z.string().optional() }).optional() });
async function channels(token: string) {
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

const plain = (text: string) => ({ type: "plain_text", text });

function messageBlocks(text: string, actions: MessageActions) {
  const button = (id: z.infer<typeof slackButton>, label: string, attendance?: string) => ({
    type: "button", action_id: id, value: actions.reference, text: plain(label),
    ...(attendance && { confirm: {
      title: plain("自分の出欠を変更"), text: plain(`この会議のあなたの出欠を「${attendance}」に変更します。`),
      confirm: plain(`${attendance}に変更`), deny: plain("戻る"),
    } }),
  });
  const elements = actions.kind === "meeting"
    ? [button("meeting_ack", "了解", "出席"), button("meeting_alternative", "代わりの案", "非同期")]
    : [button("task_accept", "引き受ける"), button("task_decline", "見送る")];
  const blocks = [];
  if (actions.kind === "task" && actions.slackUserId) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `<@${actions.slackUserId}>` } });
  }
  let section = "";
  for (const character of text) {
    const escaped = escapeText(character);
    if (section.length + escaped.length > 3000) {
      blocks.push({ type: "section", text: plain(section) });
      section = "";
    }
    section += escaped;
  }
  blocks.push({ type: "section", text: plain(section) }, { type: "actions", elements });
  return blocks;
}

async function postMessage(token: string, channel: string, text: string, actions?: MessageActions) {
  await slackRequest(new URL("chat.postMessage", api), {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      channel, text: escapeText(text), mrkdwn: false, unfurl_links: false, unfurl_media: false,
      blocks: actions && messageBlocks(text, actions),
    }),
  }, true);
}

/** 解除したトークンを Slack 側でも失効させる。 */
async function revoke(token: string) {
  await slackRequest(new URL("auth.revoke", api), { method: "POST", headers: { Authorization: `Bearer ${token}` } });
}

/**
 * Slack の制御文字を無害にする。`<!channel>`・`<!here>`・`<@U…>`・`<url|文字>` は `<` `>` で囲むので、
 * Slack の仕様どおり `&` `<` `>` を実体参照にすれば、`mrkdwn: false` に頼らずに文字のまま出る。
 */
export function escapeText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function slackConnector(env: Env): Promise<OAuthConnector> {
  const config = await slackConfig(env);
  const token = (row: Target) => workspaceToken(config.key, row.groupId, row.workspace_id, row.token_cipher ?? "");
  return {
    provider: "slack",
    oauth: {
      callback: "/slack/callback",
      authorize: (redirect, state) => authorizationUrl(config.id, redirect, state),
      async exchange(code, redirect, groupId) {
        const grant = await exchange(config, code, redirect);
        const cipher = await encryptToken(config.key, groupId, { workspaceId: grant.team.id, token: grant.access_token });
        return { workspaceId: grant.team.id, workspaceName: grant.team.name, botUserId: grant.bot_user_id, cipher };
      },
    },
    channels: async row => channels(await token(row)),
    format(name, text, footer = "") {
      if (!/^.{1,2000}$/su.test(text)) throw new HttpError(400, "invalid_input");
      return memberMessage(name, text + footer);
    },
    post: async (row, channel, text, _sendId, actions) =>
      postMessage(await token(row), slackChannelId.parse(channel), text, env.SLACK_SIGNING_SECRET?.trim() ? actions : undefined),
    disconnectWithoutTarget: true,
    disconnect: row => token(row).then(revoke).catch(() => undefined),
  };
}
