import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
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

function redirectUri(c: Context<SlackEnv>) {
  const origin = butchinguWebOrigin(c.req.header("Origin") ?? "", c);
  if (!origin) throw new HttpError(400, "invalid_origin");
  return origin + "/slack/callback";
}

const connection = z.object({
  group_id: z.uuid(), workspace_id: z.string(), workspace_name: z.string(), bot_user_id: z.string(),
  channel_id: slack.channelId.nullable(), channel_name: z.string().nullable(),
  installed_by: z.uuid().nullable(), updated_at: z.string(),
});
async function readConnection(db: Db, groupId: string) {
  const [row] = await db.select("fm_group_slack_connections", groupFilter(groupId), connection);
  return row;
}

async function credential(c: Context<SlackEnv>, groupId: string) {
  const cipher = await c.var.db.rpc("fm_group_slack_token", { p_group_id: groupId }, z.string().nullable());
  if (!cipher) throw new HttpError(409, "slack_not_connected");
  return slack.decryptToken(c.var.slack.key, groupId, cipher);
}

async function ownerChannels(c: Context<SlackEnv>, groupId: string) {
  const role = await c.var.db.rpc("fm_group_role", { p_group_id: groupId, p_write: true }, z.string().nullable());
  if (role !== "owner") throw new HttpError(403, "forbidden");
  const { token } = await credential(c, groupId);
  return slack.channels(token);
}

const callback = z.strictObject({ code: z.string().min(1).max(4096), state: z.string().regex(/^[a-f0-9]{64}$/u) });
const destination = z.strictObject({ channel_id: slack.channelId, channel_name: z.string().min(1).max(256) });
const message = z.strictObject({ text: z.string().regex(/^.{1,2000}$/su).refine(text => text.trim().length > 0) });
const base = "/:groupId/slack";
export const groupSlack = new Hono<SlackEnv>()
  .post("/slack/complete", configured, validate("json", callback), async (c) => {
    const redirect = redirectUri(c);
    const { code, state } = c.req.valid("json");
    const hash = await sha256Hex(state);
    const groupId = await c.var.db.rpc("fm_group_slack_state_group", { p_state_hash: hash }, z.uuid());
    const grant = await slack.exchange(c.var.slack, code, redirect);
    const cipher = await slack.encryptToken(c.var.slack.key, groupId, { workspaceId: grant.team.id, token: grant.access_token });
    const id = await c.var.db.rpc("fm_group_slack_complete", { p_state_hash: hash, p_workspace_id: grant.team.id,
      p_workspace_name: grant.team.name, p_bot_user_id: grant.bot_user_id, p_token_cipher: cipher }, z.uuid());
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
  .get(`${base}/channels`, validate("param", groupParam), async c =>
    c.json({ channels: await ownerChannels(c, c.req.valid("param").groupId) }))
  .put(`${base}/channel`, validate("param", groupParam), validate("json", destination), async c => {
    const { groupId } = c.req.valid("param");
    const selected = c.req.valid("json");
    const list = await ownerChannels(c, groupId);
    const channel = list.find(row => row.id === selected.channel_id);
    if (!channel) throw new HttpError(400, "invalid_slack_channel");
    await c.var.db.rpc("fm_group_slack_set_channel", {
      p_group_id: groupId, p_channel_id: channel.id, p_channel_name: channel.name,
    }, z.unknown());
    return c.body(null, 204);
  })
  .delete(base, validate("param", groupParam), async c => {
    await c.var.db.rpc("fm_group_slack_disconnect", { p_group_id: c.req.valid("param").groupId }, z.unknown());
    return c.body(null, 204);
  })
  .post(`${base}/messages`, validate("param", groupParam), validate("json", message), async c => {
    const { groupId } = c.req.valid("param");
    const { token, workspaceId } = await credential(c, groupId);
    const row = await readConnection(c.var.db, groupId);
    if (!row?.channel_id || row.workspace_id !== workspaceId) throw new HttpError(409, "slack_channel_not_configured");
    await slack.postMessage(token, row.channel_id, c.req.valid("json").text);
    return c.body(null, 204);
  });
