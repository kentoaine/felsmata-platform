import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { Db } from "../db";
import { butchinguWebOrigin, groupFilter, groupParam, validate } from "../group-http";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import * as slack from "../slack";

type SlackEnv = AppEnv & { Variables: { slack: slack.SlackConfig } };
const configured = createMiddleware<SlackEnv>(async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.set("slack", await slack.slackConfig(c.env));
  await next();
});

const limitSend = createMiddleware<SlackEnv>(async (c, next) => {
  const { success } = await c.env.GROUP_LIMITER.limit({ key: `slack-send:${c.var.user.userId}` });
  if (!success) throw new HttpError(429, "rate_limited");
  await next();
});

function redirectUri(c: Context<SlackEnv>) {
  const origin = butchinguWebOrigin(c.req.header("Origin") ?? "", c);
  if (!origin) throw new HttpError(400, "invalid_origin");
  return origin + "/slack/callback";
}

// メンバーにも owner にも同じものだけを返す（§5.2）。照合用の revision は流れB の「送る」が使う。
const connection = z.object({
  provider: z.literal("slack"), status: z.enum(["active", "revoked"]),
  workspace_name: z.string(), channel_name: z.string().nullable(), revision: z.number().int(),
});
async function readConnection(db: Db, groupId: string) {
  const query = `${groupFilter(groupId)}&select=provider,status,workspace_name,channel_name,revision`;
  const [row] = await db.select("fm_group_slack_connections", query, connection);
  if (!row) return null;
  return { connected: true, provider: row.provider, workspace_name: row.workspace_name, channel_name: row.channel_name,
    revision: row.revision, status: row.status === "revoked" ? "reconnect_required" : "active" } as const;
}

const stored = z.object({
  token_cipher: z.string(), workspace_id: z.string(), channel_id: slack.channelId.nullable(), revision: z.number().int(),
});

type Installed = { state: string; workspaceId: string; workspaceName: string; botUserId: string; cipher: string };
type Channel = { revision: number; id: string; name: string };

/**
 * service role の窓口。呼べるのは Slack のトークンの読み出し（fm_group_slack_token）・書き込み（導入。fm_group_slack_complete）・
 * 失効による無効化（fm_group_slack_disable）と、投稿先の設定（fm_group_slack_set_channel）の4つだけ。
 * 20:01 の決定は3つ（トークンの読み出し・書き込み（導入）・無効化）。set_channel は拡張（本人の確認待ち）。
 * 本人の確認（owner か active なメンバーか）を本人の JWT で済ませてから使う。鍵が無いときは、本人の確認より前に 503 にする。
 * 導入と投稿先の設定は、Slack で確かめた値（auth.test の team・users.conversations のチャンネル）だけを渡し、DB も本人の ID で owner を確かめる。
 */
function serviceDb(c: Context<SlackEnv>) {
  const key = c.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new HttpError(503, "slack_not_configured");
  const db = new Db(c.env.SUPABASE_URL, key);
  const userId = c.var.user.userId;
  return {
    token: async (groupId: string) => {
      const [row] = await db.rpc("fm_group_slack_token", { p_group_id: groupId }, stored.array());
      return row ?? null;
    },
    disable: async (groupId: string, tokenRevision: number) => {
      await db.rpc("fm_group_slack_disable", { p_group_id: groupId, p_revision: tokenRevision }, z.unknown());
    },
    complete: async (installed: Installed) => db.rpc("fm_group_slack_complete", { p_user_id: userId,
      p_state_hash: installed.state, p_workspace_id: installed.workspaceId, p_workspace_name: installed.workspaceName,
      p_bot_user_id: installed.botUserId, p_token_cipher: installed.cipher }, z.uuid()),
    setChannel: async (groupId: string, channel: Channel) => {
      await db.rpc("fm_group_slack_set_channel", { p_user_id: userId, p_group_id: groupId, p_revision: channel.revision,
        p_channel_id: channel.id, p_channel_name: channel.name }, z.unknown());
    },
  };
}
type ServiceDb = ReturnType<typeof serviceDb>;

async function credentialOf(c: Context<SlackEnv>, groupId: string, row: z.infer<typeof stored>) {
  const { token, workspaceId } = await slack.decryptToken(c.var.slack.key, groupId, row.token_cipher);
  if (workspaceId !== row.workspace_id) throw new HttpError(502, "invalid_slack_token");
  return { token, channelId: row.channel_id, revision: row.revision };
}
async function storedCredential(c: Context<SlackEnv>, service: ServiceDb, groupId: string) {
  const row = await service.token(groupId);
  if (!row) throw new HttpError(409, "slack_not_connected");
  return credentialOf(c, groupId, row);
}

async function requireRole(c: Context<SlackEnv>, groupId: string, write: boolean) {
  const role = await c.var.db.rpc("fm_group_role", { p_group_id: groupId, p_write: write }, z.string().nullable());
  if (role !== "owner") throw new HttpError(403, "forbidden");
}

const reconnectRequired = (error: unknown) => error instanceof HttpError && error.code === "slack_reconnect_required";

// 一覧と一緒に、それを読んだトークンの revision を返す。投稿先の設定は、その revision の接続にだけ書く。
async function ownerChannels(c: Context<SlackEnv>, service: ServiceDb, groupId: string) {
  await requireRole(c, groupId, true);
  const { token, revision } = await storedCredential(c, service, groupId);
  try {
    return { revision, channels: await slack.channels(token) };
  } catch (error) {
    if (reconnectRequired(error)) await service.disable(groupId, revision);
    throw error;
  }
}

async function senderName(c: Context<SlackEnv>) {
  const [profile] = await c.var.db.select("fm_profiles", `user_id=eq.${c.var.user.userId}&select=display_name`,
    z.object({ display_name: z.string() }));
  return profile?.display_name ?? "";
}

type Destination = { channel_name: string | null; revision: number | null; disabled: boolean };
function destinationChanged(c: Context<SlackEnv>, current: Destination) {
  if (current.disabled) throw new HttpError(409, "slack_reconnect_required");
  const destination = current.revision === null ? null : { channel_name: current.channel_name, revision: current.revision };
  return c.json({ error: "slack_destination_changed", destination }, 409);
}

type SendResult = "sent" | "rejected_changed" | "failed" | "unknown";
function failedSend(error: unknown): SendResult {
  if (!(error instanceof HttpError)) return "failed";
  if (error.code === "slack_delivery_unknown") return "unknown";
  if (error.code === "slack_not_connected") return "rejected_changed";
  return "failed";
}

const sendState = z.object({
  result: z.enum(["send", "sending", "sent", "failed", "unknown", "rejected_changed"]),
  channel_name: z.string().nullable(), revision: z.number().int().nullable(), disabled: z.boolean(),
});

const callback = z.strictObject({ code: z.string().min(1).max(4096), state: z.string().regex(/^[a-f0-9]{64}$/u) });
const destination = z.strictObject({ channel_id: slack.channelId, channel_name: z.string().min(1).max(256) });
const message = z.strictObject({
  sendId: z.uuid(), revision: z.number().int().positive(),
  text: z.string().regex(/^.{1,2000}$/su).refine(text => text.trim().length > 0),
});
const base = "/:groupId/slack";
export const groupSlack = new Hono<SlackEnv>()
  // 本人の JWT で state と owner を確かめ、Slack の auth.test で照合した team だけを service role で保存する。
  .post("/slack/complete", configured, validate("json", callback), async (c) => {
    const redirect = redirectUri(c);
    const service = serviceDb(c);
    const { code, state } = c.req.valid("json");
    const hash = await sha256Hex(state);
    const groupId = await c.var.db.rpc("fm_group_slack_state_group", { p_state_hash: hash }, z.uuid());
    const grant = await slack.exchange(c.var.slack, code, redirect);
    const cipher = await slack.encryptToken(c.var.slack.key, groupId, { workspaceId: grant.team.id, token: grant.access_token });
    const id = await service.complete({ state: hash, workspaceId: grant.team.id, workspaceName: grant.team.name,
      botUserId: grant.bot_user_id, cipher });
    return c.json({ group_id: id });
  })
  .use(`${base}/*`, configured)
  .post(`${base}/install`, validate("param", groupParam), async (c) => {
    const redirect = redirectUri(c);
    const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
    await c.var.db.rpc("fm_group_slack_begin", {
      p_group_id: c.req.valid("param").groupId, p_state_hash: await sha256Hex(state),
    }, z.unknown());
    return c.json({ url: slack.authorizationUrl(c.var.slack.id, redirect, state) });
  })
  .get(base, validate("param", groupParam), async c =>
    c.json(await readConnection(c.var.db, c.req.valid("param").groupId) ?? { connected: false }))
  .get(`${base}/channels`, validate("param", groupParam), async c => {
    const { channels } = await ownerChannels(c, serviceDb(c), c.req.valid("param").groupId);
    return c.json({ channels });
  })
  .put(`${base}/channel`, validate("param", groupParam), validate("json", destination), async c => {
    const { groupId } = c.req.valid("param");
    const selected = c.req.valid("json");
    const service = serviceDb(c);
    const { revision, channels } = await ownerChannels(c, service, groupId);
    const channel = channels.find(row => row.id === selected.channel_id);
    if (!channel) throw new HttpError(400, "invalid_slack_channel");
    await service.setChannel(groupId, { revision, id: channel.id, name: channel.name });
    return c.body(null, 204);
  })
  // 停止したグループでも owner は解除できる。Slack 側の失効に失敗しても、復号できなくても、DB からは消す。
  // 読んだ revision の接続だけを消し（合わなければ 409）、同じワークスペースの有効な接続がほかに無いときだけ失効させる。
  // 暗号文の読み出し自体が失敗したときは revision が分からないので、revision なし（null）で無条件に消し、失効はさせない。
  .delete(base, validate("param", groupParam), async c => {
    const { groupId } = c.req.valid("param");
    const service = serviceDb(c);
    await requireRole(c, groupId, false);
    const row = await service.token(groupId).catch(() => null);
    const credential = row && await credentialOf(c, groupId, row).catch(() => null);
    const revocable = await c.var.db.rpc("fm_group_slack_disconnect",
      { p_group_id: groupId, p_revision: row?.revision ?? null }, z.boolean());
    if (revocable && credential) await slack.revoke(credential.token).catch(() => undefined);
    return c.body(null, 204);
  })
  .post(`${base}/messages`, limitSend, validate("param", groupParam), validate("json", message), async c => {
    const { groupId } = c.req.valid("param");
    const { sendId, revision, text } = c.req.valid("json");
    const service = serviceDb(c);
    const name = await senderName(c);
    // send_begin が本人の JWT で active なメンバーかを確かめる。ここを通ったあとだけ service role を使う。
    const [state] = await c.var.db.rpc("fm_group_slack_send_begin",
      { p_group_id: groupId, p_send_id: sendId, p_revision: revision }, z.tuple([sendState]));
    if (state.result === "sent") return c.body(null, 204);
    if (state.result === "sending") throw new HttpError(409, "slack_send_in_progress");
    if (state.result === "failed") throw new HttpError(502, "slack_request_failed");
    if (state.result === "unknown") throw new HttpError(502, "slack_delivery_unknown");
    if (state.result === "rejected_changed") return destinationChanged(c, state);
    let result: SendResult = "failed";
    let tokenRevision: number | null = null;
    let revokedRevision: number | null = null;
    try {
      const credential = await storedCredential(c, service, groupId);
      if (credential.revision !== revision || !credential.channelId) {
        result = "rejected_changed";
        const current = await readConnection(c.var.db, groupId);
        return destinationChanged(c, { channel_name: current?.channel_name ?? null, revision: current?.revision ?? null,
          disabled: current?.status === "reconnect_required" });
      }
      tokenRevision = credential.revision;
      await slack.postMessage(credential.token, credential.channelId, slack.memberMessage(name, text));
      result = "sent";
      return c.body(null, 204);
    } catch (error) {
      result = failedSend(error);
      if (reconnectRequired(error)) revokedRevision = tokenRevision;
      throw error;
    } finally {
      await c.var.db.rpc("fm_group_slack_send_finish", { p_send_id: sendId, p_result: result }, z.unknown());
      if (revokedRevision !== null) await service.disable(groupId, revokedRevision);
    }
  })
  .onError((error, c) => {
    if (error instanceof slack.SlackRateLimited) {
      return c.json({ error: error.code, retry_after: error.retryAfter }, 429, { "Retry-After": String(error.retryAfter) });
    }
    throw error;
  });
