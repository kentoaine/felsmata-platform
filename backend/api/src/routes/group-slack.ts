import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { connectorFetch, randomConnectorCode } from "../connector";
import { slackService } from "../connector-service";
import type { Env } from "../env";
import { groupParam, noStore, teamWebUrl, validate } from "../group-http";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { slackButton, slackChannelId, slackUserId, verifiedSlackBody, type SlackAction } from "../slack";

const link = "/:groupId/slack/link";
const code = z.strictObject({ code: z.string().regex(/^[a-f0-9]{64}$/u) });
const noQuery = validate("query", z.strictObject({}));
export const groupSlack = new Hono<AppEnv>()
  .post(link, noStore, validate("param", groupParam), noQuery, validate("json", code), async c => {
    await c.var.db.rpc("fm_group_connector_slack_link", {
      p_group_id: c.req.valid("param").groupId, p_code_hash: await sha256Hex(c.req.valid("json").code),
    }, z.unknown());
    return c.body(null, 204);
  })
  .delete(link, noStore, validate("param", groupParam), noQuery, async c => {
    await c.var.db.rpc("fm_group_connector_slack_link", {
      p_group_id: c.req.valid("param").groupId, p_code_hash: null,
    }, z.unknown());
    return c.body(null, 204);
  });

const workspace = z.string().regex(/^T[A-Z0-9]+$/u);
const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("url_verification"), challenge: z.string().min(1).max(1024) }),
  z.object({
    type: z.literal("event_callback"), team_id: workspace, event_time: z.int().min(1).max(9999999999),
    event: z.object({ type: z.string().min(1) }),
  }),
]);
const command = z.object({
  command: z.literal("/butchingu"), team_id: workspace, channel_id: slackChannelId.or(z.string().regex(/^D[A-Z0-9]+$/u)),
  user_id: slackUserId,
});
const blockActions = z.object({
  type: z.literal("block_actions"), team: z.object({ id: workspace }), channel: z.object({ id: slackChannelId }),
  user: z.object({ id: slackUserId }),
  actions: z.tuple([z.object({
    type: z.literal("button"), action_id: slackButton, value: z.uuid(),
    action_ts: z.string().regex(/^\d{10}(?:\.\d{1,6})?$/u),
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
const channelHelp = "ブッチングでチームの送信先に設定したチャンネルから /butchingu を実行してください。";

async function act(env: Env, input: SlackAction) {
  const service = slackService(env);
  const secret = randomConnectorCode();
  const result = await service.act(input, await sha256Hex(secret)).catch((error: unknown) => {
    if (error instanceof HttpError && (error.status === 403 || error.status === 409)) return { status: "unavailable" } as const;
    throw error;
  });
  if (!("group_id" in result)) return input.action === "command" ? channelHelp : replies[result.status];
  const base = teamWebUrl(env, result.group_id);
  if (!base) throw new HttpError(503, "slack_not_configured");
  if (result.status === "link") {
    return "10分以内に <" + base + "/settings#slack-link=" + secret + "|ブッチングで本人連携を確認> し、もう一度操作してください。";
  }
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
      await slackService(c.env).uninstall(data.team_id, new Date(data.event_time * 1000).toISOString());
    }
    return c.body(null, 200);
  })
  .post("/commands", async c => {
    const input = command.safeParse(Object.fromEntries(new URLSearchParams(c.var.slackBody)));
    if (!input.success) throw new HttpError(400, "invalid_input");
    const { team_id, channel_id, user_id } = input.data;
    if (channel_id.startsWith("D")) return c.json(ephemeral(channelHelp));
    return c.json(ephemeral(await act(c.env, { action: "command", workspaceId: team_id, channelId: channel_id, userId: user_id })));
  })
  .post("/interactions", async c => {
    const { team, channel, user, actions: [button], response_url } =
      parseJson(blockActions, new URLSearchParams(c.var.slackBody).get("payload"));
    const reply = act(c.env, {
      workspaceId: team.id, channelId: channel.id, userId: user.id, action: button.action_id,
      reference: button.value, actionAt: new Date(Number(button.action_ts) * 1000).toISOString(),
    });
    if (!response_url) return c.json(ephemeral(await reply));
    c.executionCtx.waitUntil(reply
      .catch(() => "回答結果を確認できませんでした。ブッチングでご確認ください。")
      .then(text => connectorFetch("slack", response_url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ephemeral(text)),
      }, true)).catch(() => undefined));
    return c.body(null, 200);
  });
