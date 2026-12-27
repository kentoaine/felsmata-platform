import { z } from "zod";
import { connectorFetch, ConnectorRateLimited, limitedMessage, type ChatConnector, type Installation } from "./connector";
import type { Env } from "../env";
import { HttpError } from "../http";

const api = "https://api.line.me/v2/bot/";
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const phrasePattern = /^BT(?:-[A-HJ-NP-Z2-9]{4}){3}$/u;
const groupId = z.string().regex(/^C[0-9a-f]{32}$/u);
const roomId = z.string().regex(/^R[0-9a-f]{32}$/u);
const source = z.discriminatedUnion("type", [
  z.object({ type: z.literal("group"), groupId }),
  z.object({ type: z.literal("room"), roomId }),
]);
const event = z.object({
  type: z.enum(["message", "leave"]), source, timestamp: z.number().int().nonnegative().max(8640000000000000),
  replyToken: z.string().optional(), message: z.object({ type: z.literal("text"), text: z.string() }).optional(),
});
const encoder = new TextEncoder();

function config(env: Env) {
  const { LINE_CHANNEL_ACCESS_TOKEN: token, LINE_CHANNEL_SECRET: secret, LINE_BOT_BASIC_ID: basicId } = env;
  if (!token || !secret || !basicId || !/^@?[a-zA-Z0-9._-]+$/u.test(basicId)) {
    throw new HttpError(503, "line_not_configured");
  }
  return { token, secret, friendUrl: "https://line.me/R/ti/p/" + encodeURIComponent("@" + basicId.replace(/^@/u, "")) };
}

function hmacKey(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

// 合言葉を知った人が同じハッシュを別のチームの begin に直接登録できないよう、Worker の鍵で結び付ける。
async function phraseHash(secret: string, phrase: string) {
  const bytes = await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode("line:pair:" + phrase));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function lineRequest(token: string, path: string, body?: object, sendId?: string) {
  const response = await connectorFetch("line", api + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }),
      ...(sendId && { "X-Line-Retry-Key": sendId }) },
    ...(body && { body: JSON.stringify(body) }),
  }, Boolean(sendId));
  if (response.ok || (sendId && response.status === 409 && response.headers.has("x-line-accepted-request-id"))) return response;
  if (response.status === 429) {
    const error = z.object({ message: z.string() }).safeParse(await response.json().catch(() => null));
    if (error.data?.message === "You have reached your monthly limit.") throw new HttpError(429, "line_monthly_limit");
    throw new ConnectorRateLimited("line", Number(response.headers.get("Retry-After")));
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new HttpError(409, "line_reconnect_required");
  }
  throw new HttpError(502, "line_request_failed");
}

export function lineConnector(env: Env): ChatConnector {
  const { token, secret, friendUrl } = config(env);
  return {
    provider: "line",
    async pair() {
      const block = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), n => alphabet[n % alphabet.length]).join("");
      const phrase = `BT-${block()}-${block()}-${block()}`;
      return { phrase, hash: await phraseHash(secret, phrase), friendUrl };
    },
    format: (name, text, footer = "") => limitedMessage(name, text + footer, 5000),
    async post(row, channel, text, sendId) {
      if (channel !== row.workspace_id) throw new HttpError(409, "line_reconnect_required");
      await lineRequest(token, "message/push", { to: groupId.or(roomId).parse(channel), messages: [{ type: "text", text }] }, sendId);
    },
  };
}

type LineEvents = {
  complete: (hash: string, installation: Installation) => Promise<string | null>;
  leave: (workspaceId: string, eventAt: string) => Promise<void>;
};

async function verify(secret: string, signature: string | null, raw: ArrayBuffer) {
  if (!signature || !/^[A-Za-z0-9+/]{43}=$/u.test(signature)) return false;
  const decoded = atob(signature);
  if (btoa(decoded) !== signature) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(secret), Uint8Array.from(decoded, ch => ch.charCodeAt(0)), raw);
}

async function groupName(token: string, id: string) {
  const response = await lineRequest(token, `group/${id}/summary`);
  const summary = z.object({ groupId: z.literal(id), groupName: z.string().min(1) })
    .safeParse(await response.json().catch(() => null));
  if (!summary.success) throw new HttpError(502, "line_request_failed");
  return summary.data.groupName;
}

async function receiveEvent(current: z.infer<typeof event>, settings: ReturnType<typeof config>, handlers: LineEvents) {
  const { source, type, message, replyToken } = current;
  const workspaceId = source.type === "group" ? source.groupId : source.roomId;
  const eventAt = new Date(current.timestamp).toISOString();
  if (type === "leave") return handlers.leave(workspaceId, eventAt);
  if (!message || !phrasePattern.test(message.text) || !replyToken) return;
  const hash = await phraseHash(settings.secret, message.text);
  const workspaceName = source.type === "group" ? await groupName(settings.token, workspaceId) : "複数人トーク";
  const installed = await handlers.complete(hash, { workspaceId, workspaceName, eventAt });
  if (installed) {
    await lineRequest(settings.token, "message/reply", {
      replyToken, messages: [{ type: "text", text: "ブッチングとつながりました" }],
    });
  }
}

export async function receiveLineWebhook(env: Env, request: Request, handlers: LineEvents) {
  const settings = config(env);
  const raw = await request.arrayBuffer();
  if (!await verify(settings.secret, request.headers.get("x-line-signature"), raw)) {
    throw new HttpError(401, "line_invalid_signature");
  }
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); }
  catch { throw new HttpError(400, "invalid_input"); }
  const parsed = z.object({ events: z.array(z.unknown()) }).safeParse(payload);
  if (!parsed.success) throw new HttpError(400, "invalid_input");
  // 配信順を保ち、1件の失敗で同じリクエスト内の退出通知を取りこぼさない。
  let failure: HttpError | undefined;
  for (const value of parsed.data.events) {
    const current = event.safeParse(value).data;
    if (!current) continue;
    try { await receiveEvent(current, settings, handlers); }
    catch (error) { failure ??= error instanceof HttpError ? error : new HttpError(502, "line_request_failed"); }
  }
  if (failure) throw failure;
}
