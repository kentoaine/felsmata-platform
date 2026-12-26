import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { connectorFetch } from "../connectors/connector";
import { slackService } from "../connectors/connector-service";
import type { Env } from "../env";
import { groupParam, noStore, teamWebUrl, validate } from "../groups/group-http";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { slackButton, slackChannelId, slackUserId, verifiedSlackBody, type SlackAction } from "../connectors/slack";

export const slackLinkPath = "/:groupId/slack/link";
const emptyBody = bodyLimit({ maxSize: 0, onError: c => c.json({ error: "invalid_input" }, 400) });
const linkCode = z.union([
  z.strictObject({ code: z.string().regex(/^[A-HJ-NP-Z2-9]{10}$/u), expires_at: z.iso.datetime({ offset: true }) }),
  z.strictObject({ error: z.enum(["slack_already_linked", "slack_not_connected"]) }),
]);
const noQuery = validate("query", z.strictObject({}));
export const groupSlack = new Hono<AppEnv>()
  .get(slackLinkPath, validate("param", groupParam), noQuery, async c => {
    const linked = await c.var.db.rpc("fm_group_connector_slack_linked", {
      p_group_id: c.req.valid("param").groupId,
    }, z.boolean());
    return c.json({ linked });
  })
  .post(slackLinkPath, validate("param", groupParam), noQuery, emptyBody, async c => {
    const issued = await c.var.db.rpc("fm_group_connector_slack_link", {
      p_group_id: c.req.valid("param").groupId,
    }, linkCode);
    if ("error" in issued) throw new HttpError(409, issued.error);
    return c.json(issued);
  })
  .delete(slackLinkPath, validate("param", groupParam), noQuery, async c => {
    await c.var.db.rpc("fm_group_connector_slack_unlink", {
      p_group_id: c.req.valid("param").groupId,
    }, z.unknown());
    return c.body(null, 204);
  });

const workspace = z.string().regex(/^T[A-Z0-9]+$/u);
const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("url_verification"), challenge: z.string().min(1).max(1024) }),
  z.object({
    type: z.literal("event_callback"), team_id: workspace, event_time: z.int().min(1).max(9999999999),
    event_id: z.string().min(1).max(128),
    event: z.object({ type: z.string().min(1), tokens: z.object({ bot: slackUserId.array().optional() }).optional() }),
  }),
]);
const command = z.object({
  command: z.literal("/butchingu"), team_id: workspace, channel_id: slackChannelId.or(z.string().regex(/^D[A-Z0-9]+$/u)),
  user_id: slackUserId, text: z.string().trim().default(""),
});
const actionTime = z.string().regex(/^\d{10}(?:\.\d{1,6})?$/u).transform(value => {
  const seconds = new Date(Number(value.slice(0, 10)) * 1000).toISOString().slice(0, 19);
  return seconds + "." + value.slice(11).padEnd(6, "0") + "Z";
});
const blockActions = z.object({
  type: z.literal("block_actions"), team: z.object({ id: workspace }), channel: z.object({ id: slackChannelId }),
  user: z.object({ id: slackUserId }),
  actions: z.tuple([z.object({
    type: z.literal("button"), action_id: slackButton, value: z.uuid(),
    action_ts: actionTime,
  })]),
  response_url: z.string().regex(/^https:\/\/hooks\.slack\.com\/actions\/[\w-]+\/[\w-]+\/[\w-]+$/u).optional(),
});

function parseJson<S extends z.ZodType>(schema: S, raw: string | null): z.infer<S> {
  let value: unknown;
  try { value = JSON.parse(raw ?? ""); }
  catch { throw new HttpError(400, "invalid_input"); }
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, "invalid_input");
  return result.data;
}

const replies = {
  attending: "あなたの出欠を「出席」に変更しました。",
  async: "あなたの出欠を「非同期」に変更しました。",
  accepted: "依頼を引き受けました。あなたが担当になりました。",
  declined: "依頼を見送りました。",
  unavailable: "この操作はできません。チームの送信先と最新の状況をブッチングで確認してください。",
};
const linkReplies = {
  linked: "ブッチングと連携しました。もう一度操作してください。",
  invalid: "連携できませんでした。コードの有効期限とワークスペース、連携状態を確認してください。",
  limited: "連携を試した回数が上限に達しました。しばらく待ってからコードを出し直してください。",
};

function linkHelp(env: Env, groupId?: string) {
  const base = teamWebUrl(env, groupId ?? "");
  if (!base) throw new HttpError(503, "slack_not_configured");
  const settings = groupId ? base + "/settings" : new URL("/settings", base).href;
  return `<${settings}|ブッチングの設定>でコードを出し、Slack で /butchingu link コード を実行してください。`;
}

async function act(env: Env, input: SlackAction) {
  const result = await slackService(env).act(input).catch((error: unknown) => {
    if (error instanceof HttpError && (error.status === 403 || error.status === 409)) return { status: "unavailable" } as const;
    throw error;
  });
  if (!("group_id" in result)) return input.action === "command" ? linkHelp(env) : replies[result.status];
  if (result.status === "link") return linkHelp(env, result.group_id);
  const base = teamWebUrl(env, result.group_id);
  if (!base) throw new HttpError(503, "slack_not_configured");
  return "ブッチングと連携済みです。<" + base + "/meetings|会議> ・ <" + base + "/tasks|タスク>";
}

const ephemeral = (text: string) => ({ response_type: "ephemeral", replace_original: false, text });

export const slackWebhook = new Hono<AppEnv & { Variables: { slackBody: string } }>()
  .use("*", noStore, bodyLimit({ maxSize: 1024 * 1024, onError: c => c.json({ error: "invalid_input" }, 413) }))
  .use("*", async (c, next) => {
    c.set("slackBody", await verifiedSlackBody(c.env, c.req.raw));
    await next();
  })
  .post("/events", async c => {
    const data = parseJson(event, c.var.slackBody);
    if (data.type === "url_verification") return c.json({ challenge: data.challenge });
    if (data.event.type === "app_uninstalled") {
      await slackService(c.env).uninstall(data.team_id, data.event_id, null);
    } else if (data.event.type === "tokens_revoked" && data.event.tokens?.bot?.length) {
      await slackService(c.env).uninstall(data.team_id, data.event_id, data.event.tokens.bot);
    }
    return c.body(null, 200);
  })
  .post("/commands", async c => {
    const input = command.safeParse(Object.fromEntries(new URLSearchParams(c.var.slackBody)));
    if (!input.success) throw new HttpError(400, "invalid_input");
    const { team_id, channel_id, user_id, text } = input.data;
    const code = /^link\s+(\S+)$/iu.exec(text)?.[1];
    if (code) {
      const status = await slackService(c.env).accept(team_id, user_id, await sha256Hex(code.toUpperCase()));
      return c.json(ephemeral(linkReplies[status]));
    }
    if (text || channel_id.startsWith("D")) return c.json(ephemeral(linkHelp(c.env)));
    return c.json(ephemeral(await act(c.env, { action: "command", workspaceId: team_id, channelId: channel_id, userId: user_id })));
  })
  .post("/interactions", async c => {
    const { team, channel, user, actions: [button], response_url } =
      parseJson(blockActions, new URLSearchParams(c.var.slackBody).get("payload"));
    const reply = act(c.env, {
      workspaceId: team.id, channelId: channel.id, userId: user.id, action: button.action_id,
      reference: button.value, actionAt: button.action_ts,
    });
    if (!response_url) return c.json(ephemeral(await reply));
    c.executionCtx.waitUntil(reply
      .catch(() => "回答結果を確認できませんでした。ブッチングでご確認ください。")
      .then(text => connectorFetch("slack", response_url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ephemeral(text)),
      }, true)).catch(() => undefined));
    return c.body(null, 200);
  });
