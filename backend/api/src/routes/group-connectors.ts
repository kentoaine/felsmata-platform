import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { ConnectorRateLimited, memberMessage, provider, randomConnectorCode, type Connector, type Provider } from "../connectors/connector";
import { configure, connectorService, reconnect } from "../connectors/connector-service";
import type { Db } from "../db";
import { butchinguWebOrigin, groupFilter, groupParam, noStore, validate } from "../groups/group-http";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { receiveLineWebhook } from "../connectors/line";
import { draftStyle, meetingFooter, meetingReference } from "../groups/muripo-text";

type ConnectorEnv = AppEnv & { Variables: { connector: Connector; service: ReturnType<typeof connectorService> } };

const configured = createMiddleware<ConnectorEnv>(async (c, next) => {
  const name = provider.safeParse(c.req.param("provider")).data;
  if (!name) throw new HttpError(404, "not_found");
  c.set("service", connectorService(c.env, name));
  c.set("connector", await configure(c.env, name));
  await next();
});

const limitSend = createMiddleware<ConnectorEnv>(async (c, next) => {
  const { connector, user } = c.var;
  const { success } = await c.env.GROUP_LIMITER.limit({ key: `${connector.provider}-send:${user.userId}` });
  if (!success) throw new HttpError(429, "rate_limited");
  await next();
});

function webOrigin(c: Context<ConnectorEnv>) {
  const origin = butchinguWebOrigin(c.req.header("Origin") ?? "", c);
  if (!origin) throw new HttpError(400, "invalid_origin");
  return origin;
}

const connection = z.object({
  provider, status: z.enum(["active", "revoked"]),
  workspace_name: z.string(), channel_name: z.string().nullable(), revision: z.number().int(),
});
async function connections(db: Db, groupId: string, name?: Provider) {
  const query = groupFilter(groupId) + (name ? `&provider=eq.${name}` : "") + "&select=provider,status,workspace_name,channel_name,revision";
  const rows = await db.select("fm_group_connector_connections", query, connection);
  return rows.map(row => ({ ...row, connected: true, status: row.status === "revoked" ? "reconnect_required" : "active" }));
}
const disconnected = (name: Provider) => ({ provider: name, connected: false, status: "disconnected" });

async function memberRole(c: Context<ConnectorEnv>, groupId: string, write = false) {
  const role = await c.var.db.rpc("fm_group_role", { p_group_id: groupId, p_write: write }, z.string().nullable());
  if (!role) throw new HttpError(403, "forbidden");
  return role;
}

async function requireOwner(c: Context<ConnectorEnv>, groupId: string, write: boolean) {
  if (await memberRole(c, groupId, write) !== "owner") throw new HttpError(403, "forbidden");
}

async function ownerChannels(c: Context<ConnectorEnv>, groupId: string, expected?: number) {
  const { connector, service } = c.var;
  await requireOwner(c, groupId, true);
  if (!("channels" in connector)) throw new HttpError(400, "line_pairing_required");
  const row = await service.target(groupId);
  if (!row) throw new HttpError(409, `${connector.provider}_not_connected`);
  if (row.disabled) throw new HttpError(409, `${connector.provider}_reconnect_required`);
  if (expected !== undefined && expected !== row.revision) throw new HttpError(409, "conflict");
  try {
    return { revision: row.revision, selected_id: row.channel_id, channels: await connector.channels(row) };
  } catch (error) {
    if (reconnect(error, connector.provider)) await service.disable(groupId, row.revision);
    throw error;
  }
}

async function senderName(c: Context<ConnectorEnv>) {
  const [profile] = await c.var.db.select("fm_profiles", `user_id=eq.${c.var.user.userId}&select=display_name`,
    z.object({ display_name: z.string() }));
  return profile?.display_name ?? "";
}

type Destination = { channel_name: string | null; revision: number | null; disabled: boolean };
function destinationChanged(c: Context<ConnectorEnv>, current: Destination) {
  const name = c.var.connector.provider;
  if (current.disabled) throw new HttpError(409, `${name}_reconnect_required`);
  const destination = current.revision === null ? null : { channel_name: current.channel_name, revision: current.revision };
  return c.json({ error: `${name}_destination_changed`, destination }, 409);
}

const sendState = z.object({
  result: z.enum(["send", "sending", "sent", "failed", "unknown", "rejected_changed"]),
  channel_name: z.string().nullable(), revision: z.number().int().nullable(), disabled: z.boolean(),
  meeting: z.unknown().optional(),
});
const plainMessage = z.strictObject({
  sendId: z.uuid(), revision: z.number().int().positive(),
  text: z.string().min(1).max(5000).refine(text => text.trim().length > 0),
});
const message = z.union([plainMessage, plainMessage.extend({ meetingId: z.uuid(), kind: draftStyle.shape.kind })]);
type SendResult = Exclude<z.infer<typeof sendState>["result"], "send" | "sending">;

async function finishSend(db: Db, name: Provider, sendId: string, result: SendResult) {
  const args = { p_provider: name, p_send_id: sendId, p_result: result };
  for (let attempt = 1; ; attempt++) {
    try {
      await db.rpc("fm_group_connector_send_finish", args, z.unknown(), AbortSignal.timeout(2500));
      return;
    } catch (error) {
      if (attempt === 3 || (error instanceof HttpError && error.status < 500)) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 100));
    }
  }
}

async function send(c: Context<ConnectorEnv>, groupId: string, input: z.infer<typeof message>) {
  const { db, connector, service } = c.var;
  const { sendId, revision, text } = input;
  const name = connector.provider;
  const sender = await senderName(c);
  const plain = "meetingId" in input ? undefined : connector.format(sender, text);
  const [state] = await db.rpc("fm_group_connector_send_begin", {
    p_group_id: groupId, p_provider: name, p_send_id: sendId, p_revision: revision,
    ...("meetingId" in input && { p_meeting_id: input.meetingId, p_kind: input.kind }),
  }, z.tuple([sendState]));
  if (state.result === "sent") return c.body(null, 204);
  if (state.result === "sending") throw new HttpError(409, `${name}_send_in_progress`);
  if (state.result === "failed") throw new HttpError(502, `${name}_request_failed`);
  if (state.result === "unknown") throw new HttpError(502, `${name}_delivery_unknown`);
  if (state.result === "rejected_changed") return destinationChanged(c, state);

  let result: SendResult = "failed";
  let revoked = false;
  try {
    const meeting = "meetingId" in input ? meetingReference.parse(state.meeting) : undefined;
    const content = plain ?? connector.format(sender, text, meeting && meetingFooter(meeting, c.env.TIME_ZONE));
    const row = await service.target(groupId);
    if (!row?.channel_id || row.revision !== revision || row.disabled) {
      result = "rejected_changed";
      const [current] = await connections(db, groupId, name);
      return destinationChanged(c, { channel_name: current?.channel_name ?? null, revision: current?.revision ?? null,
        disabled: current?.status === "reconnect_required" });
    }
    await connector.post(row, row.channel_id, content, sendId, meeting && { kind: "meeting", reference: meeting.action_id });
    result = "sent";
    return c.body(null, 204);
  } catch (error) {
    if (error instanceof HttpError && error.code === `${name}_delivery_unknown`) result = "unknown";
    revoked = reconnect(error, name);
    throw error;
  } finally {
    try {
      await finishSend(db, name, sendId, result);
    } finally {
      if (revoked) await service.disable(groupId, revision);
    }
  }
}

const callback = z.strictObject({ code: z.string().min(1).max(4096), state: z.string().regex(/^[a-f0-9]{64}$/u) });
const destination = z.strictObject({ channel_id: z.string().min(1).max(256), revision: z.number().int().positive() });
const displayed = z.object({ revision: z.coerce.number().int().positive().optional() });
const list = "/:groupId/connectors";
const base = `${list}/:provider`;
export const groupConnectors = new Hono<ConnectorEnv>()
  .use(`${list}/*`, noStore)
  .get(list, validate("param", groupParam), async c => {
    const { groupId } = c.req.valid("param");
    const owner = await memberRole(c, groupId) === "owner";
    const rows = await connections(c.var.db, groupId);
    const connectors = await Promise.all(provider.options.map(async name => {
      try {
        connectorService(c.env, name);
        await configure(c.env, name);
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 503)) throw error;
        return { provider: name, connected: false, status: "not_configured" };
      }
      return rows.find(row => row.provider === name) ?? disconnected(name);
    }));
    if (c.req.query("include") !== "message_limits") return c.json({ connectors, owner });
    const senderLineLength = memberMessage(await senderName(c), "").length;
    return c.json({ connectors, owner, message_limits: {
      slack: 2000, discord: Math.max(0, 2000 - senderLineLength), line: Math.max(0, 5000 - senderLineLength),
    } });
  })
  .post("/connectors/:provider/complete", noStore, configured, validate("json", callback), async c => {
    const { connector, service, db, user } = c.var;
    if (!("oauth" in connector)) throw new HttpError(400, "line_pairing_required");
    const redirect = webOrigin(c) + connector.oauth.callback;
    const { code, state } = c.req.valid("json");
    const hash = await sha256Hex(state);
    const groupId = await db.rpc("fm_group_connector_state_group", { p_provider: connector.provider, p_state_hash: hash }, z.uuid());
    const installed = await connector.oauth.exchange(code, redirect, groupId);
    const id = await service.complete(user.userId, hash, installed);
    if (id !== groupId) throw new HttpError(409, "conflict");
    return c.json({ group_id: id });
  })
  .use(`${base}/*`, configured)
  .get(base, validate("param", groupParam), async c => {
    const name = c.var.connector.provider;
    const { groupId } = c.req.valid("param");
    await memberRole(c, groupId);
    const [current] = await connections(c.var.db, groupId, name);
    return c.json(current ?? disconnected(name));
  })
  .post(`${base}/install`, validate("param", groupParam), async c => {
    const { connector, db } = c.var;
    const origin = webOrigin(c);
    const begin = (hash: string) => db.rpc("fm_group_connector_begin", {
      p_group_id: c.req.valid("param").groupId, p_provider: connector.provider, p_state_hash: hash,
    }, z.string());
    if ("pair" in connector) {
      const { phrase, hash, friendUrl } = await connector.pair();
      return c.json({ phrase, friend_url: friendUrl, expires_at: await begin(hash) });
    }
    const state = randomConnectorCode();
    await begin(await sha256Hex(state));
    return c.json({ url: connector.oauth.authorize(origin + connector.oauth.callback, state) });
  })
  .get(`${base}/channels`, validate("param", groupParam), async c =>
    c.json(await ownerChannels(c, c.req.valid("param").groupId)))
  .put(`${base}/channel`, validate("param", groupParam), validate("json", destination), async c => {
    const { groupId } = c.req.valid("param");
    const selected = c.req.valid("json");
    const { revision, channels } = await ownerChannels(c, groupId, selected.revision);
    const channel = channels.find(row => row.id === selected.channel_id);
    if (!channel) throw new HttpError(400, `invalid_${c.var.connector.provider}_channel`);
    await c.var.service.setChannel(c.var.user.userId, groupId, { revision, ...channel });
    return c.body(null, 204);
  })
  .delete(base, validate("param", groupParam), validate("query", displayed), async c => {
    const { groupId } = c.req.valid("param");
    const expected = c.req.valid("query").revision;
    const { connector, db, service } = c.var;
    await requireOwner(c, groupId, false);
    const row = await service.target(groupId).catch((error: unknown) => {
      if ("disconnectWithoutTarget" in connector && connector.disconnectWithoutTarget) return null;
      throw error;
    });
    if (row && expected !== undefined && expected !== row.revision) throw new HttpError(409, "conflict");
    const last = await db.rpc("fm_group_connector_disconnect",
      { p_group_id: groupId, p_provider: connector.provider, p_revision: expected ?? row?.revision ?? null }, z.boolean());
    if (last && row && "disconnect" in connector) await connector.disconnect(row);
    return c.body(null, 204);
  })
  .post(`${base}/messages`, limitSend, validate("param", groupParam), validate("json", message), c =>
    send(c, c.req.valid("param").groupId, c.req.valid("json")))
  .onError((error, c) => {
    if (error instanceof ConnectorRateLimited) {
      return c.json({ error: error.code, retry_after: error.retryAfter }, 429, { "Retry-After": String(error.retryAfter) });
    }
    throw error;
  });

export const lineWebhook = new Hono<AppEnv>()
  .post("/line/webhook", bodyLimit({ maxSize: 1024 * 1024, onError: c => c.json({ error: "invalid_input" }, 413) }), async c => {
    const service = connectorService(c.env, "line");
    await receiveLineWebhook(c.env, c.req.raw, {
      complete: (hash, installed) => service.complete(null, hash, installed),
      leave: service.lineLeave,
    });
    return c.body(null, 200);
  });
