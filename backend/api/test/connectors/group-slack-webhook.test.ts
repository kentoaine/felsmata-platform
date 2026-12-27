import { createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256Hex } from "../../src/hash";
import { app } from "../../src/index";
import { encryptToken } from "../../src/connectors/slack";
import { background, env, fakeDb, request, web } from "../groups/group-request";

const signingSecret = crypto.randomUUID();
const groupId = crypto.randomUUID();
const bindings = { ...env, SLACK_SIGNING_SECRET: signingSecret, SUPABASE_SERVICE_ROLE_KEY: crypto.randomUUID(),
  BUTCHINGU_WEB_ORIGINS: web + ",https://second.example.invalid" };
const verification = '{ "type": "url_verification", "challenge": "Slack の確認 + &" }\n';
const command = new URLSearchParams({ command: "/butchingu", team_id: "T1", channel_id: "C2", user_id: "U3" }).toString();
const actionId = crypto.randomUUID();
const action = { type: "button", action_id: "meeting_ack", value: actionId, action_ts: "1798160400.123456" };
const interaction = (extra: object = {}) => new URLSearchParams({ payload: JSON.stringify({
  type: "block_actions", team: { id: "T1" }, channel: { id: "C2" }, user: { id: "U3" },
  actions: [action], ...extra,
}) }).toString();
const replyUrl = "https://hooks.slack.com/actions/T1/1234/response-id";
const seconds = () => Math.floor(Date.now() / 1000);
const signature = (body: string, timestamp: number) =>
  "v0=" + createHmac("sha256", signingSecret).update("v0:" + String(timestamp) + ":" + body).digest("hex");

type PostOptions = {
  time?: number; signed?: string; headers?: Record<string, string>; config?: object; work?: ReturnType<typeof background>;
};
const jsonBody = (init: RequestInit | undefined): unknown => JSON.parse(z.string().parse(init?.body));
function post(path: string, body: string, options: PostOptions = {}) {
  const at = options.time ?? seconds();
  return app.request("/slack/" + path, {
    method: "POST", body, headers: {
      "Content-Type": path === "events" ? "application/json" : "application/x-www-form-urlencoded",
      "X-Slack-Request-Timestamp": String(at), "X-Slack-Signature": signature(options.signed ?? body, at),
      ...options.headers,
    },
  }, { ...bindings, ...options.config }, options.work?.ctx);
}

function mockSlack(result: unknown = null) {
  const service = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe(env.SUPABASE_URL);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer " + bindings.SUPABASE_SERVICE_ROLE_KEY);
    return result instanceof Response ? result : Response.json(result);
  });
  const reply = vi.fn((url: URL, init: RequestInit) => {
    expect(url.href).toBe(replyUrl);
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    return new Response("ok");
  });
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const url = new URL(input);
    return Promise.resolve(url.origin === env.SUPABASE_URL ? service(url, init) : reply(url, init));
  });
  return { service, reply };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it.each([-300, 0, 300])("署名した生の UTF-8 本文を検証し、時刻差 %i 秒でも challenge だけを返す", async offset => {
  vi.useFakeTimers();
  const { service, reply } = mockSlack();
  const res = await post("events", verification, { time: seconds() + offset });
  expect([res.status, await res.json(), res.headers.get("cache-control")]).toEqual([200, { challenge: "Slack の確認 + &" }, "no-store"]);
  expect(service).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
});

it.each([["events", verification], ["commands", command], ["interactions", interaction()]])(
  "%s は署名・時刻・バージョン・本文が合わなければ DB と返信先に触れない", async (path, body) => {
    const { service, reply } = mockSlack();
    const now = seconds();
    const invalid: PostOptions[] = [
      { time: now - 301 }, { time: now + 302 }, { signed: body + "\n" },
      { headers: { "X-Slack-Request-Timestamp": "invalid" } }, { headers: { "X-Slack-Signature": "" } },
      { headers: { "X-Slack-Signature": signature(body, now).replace("v0", "v1") } },
      { config: { SLACK_SIGNING_SECRET: crypto.randomUUID() } },
    ];
    for (const options of invalid) {
      const res = await post(path, body, options);
      expect([res.status, await res.json()]).toEqual([401, { error: "slack_invalid_signature" }]);
    }
    expect((await post(path, body, { config: { SLACK_SIGNING_SECRET: undefined } })).status).toBe(503);
    expect(service).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  },
);

it("署名があっても壊れたイベント・フォームや別のコマンド・未知の操作・複数操作を受け付けない", async () => {
  const { service, reply } = mockSlack();
  for (const [path, body] of [
    ["events", "{"], ["events", "{}"], ["events", '{"type":"event_callback"}'],
    ["commands", command.replace("butchingu", "another")], ["commands", command.replace("U3", "<@U1>")],
    ["interactions", "payload=%"], ["interactions", interaction({ actions: [] })],
    ["interactions", interaction({ actions: [action, action] })],
    ["interactions", interaction({ actions: [{ ...action, action_id: "other" }] })],
    ["interactions", interaction({ actions: [{ ...action, value: "not-a-uuid" }] })],
  ] as const) {
    expect((await post(path, body)).status).toBe(400);
  }
  expect((await post("events", "a".repeat(1024 * 1024 + 1))).status).toBe(413);
  expect(service).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
});

const callback = (event: object, id = "Ev1") => JSON.stringify({
  type: "event_callback", team_id: "T1", event_id: id, event_time: seconds() + 1, event,
});
const removed = { type: "app_uninstalled" };
const revoked = { type: "tokens_revoked", tokens: { bot: ["U1"], oauth: ["U2"] } };
const eventTargets = "/rest/v1/rpc/fm_group_connector_slack_event_targets";
const uninstall = "/rest/v1/rpc/fm_group_connector_slack_uninstall";

it("イベント ID のない削除を拒否し、ユーザーだけの失効や他のイベントでは接続に触れない", async () => {
  const { service } = mockSlack();
  expect((await post("events", callback(removed, ""))).status).toBe(400);
  expect((await post("events", callback({ type: "app_mention" }))).status).toBe(200);
  for (const tokens of [{ oauth: ["U2"] }, { bot: [], oauth: ["U2"] }]) {
    expect((await post("events", callback({ type: "tokens_revoked", tokens }))).status).toBe(200);
  }
  expect(service).not.toHaveBeenCalled();
});

async function eventFixture(auth: Response) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const config = {
    SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: crypto.randomUUID(), SLACK_TOKEN_KEY: btoa(String.fromCharCode(...bytes)),
  };
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
  const token = crypto.randomUUID();
  const token_cipher = await encryptToken(key, groupId, { workspaceId: "T1", token });
  const target = { group_id: groupId, revision: 3, token_cipher };
  const { service } = mockSlack([target]);
  const dbFetch = fetch;
  const probe = vi.fn((url: string, init: RequestInit) => {
    expect(url).toBe("https://slack.com/api/auth.test");
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer " + token);
    return auth;
  });
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => new URL(url).origin === env.SUPABASE_URL
    ? dbFetch(url, init) : Promise.resolve(probe(url, init)));
  return { config, probe, service };
}

it.each([removed, revoked])("$type は失効した Bot の接続だけをイベント ID と版で無効にする", async event => {
  const { service, config, probe } = await eventFixture(Response.json({ ok: false, error: "token_revoked" }));
  const body = callback(event);
  expect((await post("events", body, { config })).status).toBe(200);
  expect(service.mock.calls.map(([url]) => url.pathname)).toEqual([eventTargets, uninstall]);
  expect(jsonBody(service.mock.calls[0]?.[1])).toEqual({
    p_workspace_id: "T1", p_event_id: "Ev1", p_bot_user_ids: event.type === "tokens_revoked" ? ["U1"] : null,
  });
  expect(jsonBody(service.mock.calls[1]?.[1])).toEqual({
    p_workspace_id: "T1", p_event_id: "Ev1", p_revoked: [{ group_id: groupId, revision: 3 }],
  });
  service.mockReturnValueOnce(Response.json(null));
  expect((await post("events", body, { config })).status).toBe(200);
  expect(probe).toHaveBeenCalledOnce();
  expect(service.mock.calls.map(([url]) => url.pathname)).toEqual([eventTargets, uninstall, eventTargets]);
});

it.each([removed, revoked])("$type が1秒進んで届いても再導入済みの有効な接続を切らない", async event => {
  const { service, config, probe } = await eventFixture(Response.json({ ok: true, team_id: "T1", user_id: "U1" }));
  expect((await post("events", callback(event), { config })).status).toBe(200);
  expect(probe).toHaveBeenCalledOnce();
  expect(jsonBody(service.mock.calls[1]?.[1])).toEqual({ p_workspace_id: "T1", p_event_id: "Ev1", p_revoked: [] });
});

it("Slack の照会が失敗したらイベントを処理済みにせず再送を受け付ける", async () => {
  const { service, config } = await eventFixture(new Response(null, { status: 503 }));
  expect((await post("events", callback(removed), { config })).status).toBe(502);
  expect(service.mock.calls.map(([url]) => url.pathname)).toEqual([eventTargets]);
});

const ephemeral = z.strictObject({ response_type: z.literal("ephemeral"), replace_original: z.literal(false), text: z.string() });
const params = z.strictObject({
  p_workspace_id: z.literal("T1"), p_channel_id: z.literal("C2"), p_slack_user_id: z.literal("U3"),
  p_action: z.string(), p_reference: z.uuid().nullable(), p_action_at: z.string().nullable(),
});

it.each([["commands", command], ["interactions", interaction()]])(
  "未連携の %s にはコードを発行せず本人だけに設定を案内する", async (path, body) => {
    const { service } = mockSlack({ status: "link", group_id: groupId });
    const res = await post(path, body);
    expect(res.status).toBe(200);
    const { text } = ephemeral.parse(await res.json());
    expect(text).toContain(web + "/t/" + groupId + "/settings|");
    expect(text).toContain("/butchingu link コード");
    expect(text).not.toContain("#slack-link");
    expect(service.mock.calls[0]?.[0].pathname).toBe("/rest/v1/rpc/fm_group_connector_slack_action");
    const args = params.parse(jsonBody(service.mock.calls[0]?.[1]));
    expect(args.p_reference).toBe(path === "commands" ? null : actionId);
    expect(args.p_action).toBe(path === "commands" ? "command" : "meeting_ack");
    const again = ephemeral.parse(await (await post(path, body)).json());
    expect(again.text).toBe(text);
  },
);

it("連携済みの /butchingu はチームの会議とタスクを案内し、外部の Origin にコードを送らない", async () => {
  mockSlack({ status: "connected", group_id: groupId });
  const res = await post("commands", command, { headers: { Origin: "https://other.invalid" } });
  const { text } = ephemeral.parse(await res.json());
  expect(text).toContain(web + "/t/" + groupId + "/meetings");
  expect(text).toContain(web + "/t/" + groupId + "/tasks");
  expect(text).not.toContain("slack-link");
  expect((await post("commands", command, { config: { BUTCHINGU_WEB_ORIGINS: "https://ex.invalid/?redirect=" } })).status).toBe(503);
  expect((await post("commands", command, { config: { SUPABASE_SERVICE_ROLE_KEY: undefined } })).status).toBe(503);
});

it("DM とチームを特定できないチャンネルには本人だけに使い方を案内する", async () => {
  const { service, reply } = mockSlack({ status: "unavailable" });
  for (const channel of ["D1", "C9"]) {
    const res = await post("commands", command.replace("C2", channel));
    expect(res.status).toBe(200);
    const { text } = ephemeral.parse(await res.json());
    expect(text).toContain("/butchingu link コード");
    expect(text).toContain(web + "/settings|");
    expect(text).not.toContain(groupId);
  }
  expect(service).toHaveBeenCalledOnce();
  expect(reply).not.toHaveBeenCalled();
});

it.each([
  ["meeting_ack", "attending", "出席"], ["meeting_alternative", "async", "非同期"],
  ["task_accept", "accepted", "引き受けました"], ["task_decline", "declined", "見送りました"],
])("ボタン %s は署名された参照と時刻で回答し、元の投稿を残して本人にだけ送る", async (id, status, label) => {
  const { service, reply } = mockSlack({ status });
  const work = background();
  const res = await post("interactions", interaction({ response_url: replyUrl, actions: [{ ...action, action_id: id }] }), { work });
  expect([res.status, await res.text()]).toEqual([200, ""]);
  await work.finish();
  expect(service).toHaveBeenCalledOnce();
  const args = params.parse(jsonBody(service.mock.calls[0]?.[1]));
  expect([args.p_action, args.p_reference, args.p_action_at]).toEqual([id, actionId, "2026-12-25T01:00:00.123456Z"]);
  expect(reply).toHaveBeenCalledOnce();
  const { text } = ephemeral.parse(jsonBody(reply.mock.calls[0]?.[1]));
  expect(text).toContain(label);
  expect(text).not.toContain(groupId);
  expect(text).not.toContain(actionId);
});

it("未連携ボタンもチャンネルには送らず、操作本人宛てにだけ設定リンクを返す", async () => {
  const { reply } = mockSlack({ status: "link", group_id: groupId });
  const work = background();
  await post("interactions", interaction({ response_url: replyUrl }), { work });
  await work.finish();
  expect(ephemeral.parse(jsonBody(reply.mock.calls[0]?.[1])).text)
    .toContain(web + "/t/" + groupId + "/settings|");
});

it("署名済みでも外部ホスト、クエリ、資格情報や別 API への返信と出欠変更を拒否", async () => {
  const { service, reply } = mockSlack();
  for (const url of [replyUrl + "?x", replyUrl.replace("hooks.", "hooks.slack.com@other."),
    replyUrl.replace("slack.com", "slack.com.example.invalid"), replyUrl.replace("/actions/", "/services/")]) {
    expect((await post("interactions", interaction({ response_url: url }))).status).toBe(400);
  }
  expect(reply).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
});

it("回答の競合時は再処理せず、既に使えないことだけを本人に伝える", async () => {
  const { service } = mockSlack(new Response(null, { status: 409 }));
  const res = await post("interactions", interaction());
  expect(res.status).toBe(200);
  expect(ephemeral.parse(await res.json()).text).toContain("操作はできません");
  expect(service).toHaveBeenCalledOnce();
});

const link = "/v1/groups/" + groupId + "/slack/link";
it("旧形式のコードや利用者を指定する本文・クエリでは連携できない", async () => {
  const db = fakeDb(null, 204);
  const code = "a".repeat(64);
  for (const body of [{ code }, { code, userId: crypto.randomUUID() }, { code: "no" }, {}]) {
    expect((await request("POST", link, body)).status).toBe(400);
  }
  for (const method of ["GET", "POST", "DELETE"]) {
    const unauthorized = await app.request(link, { method }, env);
    expect([unauthorized.status, unauthorized.headers.get("cache-control")]).toEqual([401, "no-store"]);
    const invalid = await request(method, link + "?code=" + code);
    expect([invalid.status, invalid.headers.get("cache-control")]).toEqual([400, "no-store"]);
  }
  expect(db).not.toHaveBeenCalled();
});

const issued = { code: "A2BC3DFG4H", expires_at: new Date(Date.now() + 600000).toISOString() };
it("Web の本人だけが連携状態を読み、本文なしでコードを発行し、解除できる", async () => {
  const db = fakeDb(issued);
  db.mockReturnValueOnce(Response.json(false));
  const status = await request("GET", link);
  expect([status.status, await status.json()]).toEqual([200, { linked: false }]);
  const issue = await request("POST", link);
  expect([issue.status, await issue.json()]).toEqual([200, issued]);
  db.mockReturnValueOnce(Response.json(true));
  const linked = await request("GET", link);
  expect([linked.status, await linked.json()]).toEqual([200, { linked: true }]);
  db.mockReturnValueOnce(new Response(null, { status: 204 }));
  const remove = await request("DELETE", link);
  expect([remove.status, await remove.text()]).toEqual([204, ""]);
  for (const res of [status, issue, linked, remove]) expect(res.headers.get("cache-control")).toBe("no-store");
  expect(db.mock.calls.map(([url, init]) => [url.pathname, jsonBody(init)])).toEqual(
    ["slack_linked", "slack_link", "slack_linked", "slack_unlink"].map(name =>
      ["/rest/v1/rpc/fm_group_connector_" + name, { p_group_id: groupId }]));
});

it.each(["slack_already_linked", "slack_not_connected"])("本人連携を開始できない場合は 409 %s を返す", async error => {
  fakeDb({ error });
  const res = await request("POST", link);
  expect([res.status, await res.json(), res.headers.get("cache-control")]).toEqual([409, { error }, "no-store"]);
});

it.each(["D1", "C2", "G9"])("署名された link は %s からでも本人とワークスペースとコードのハッシュだけで照合する", async channel => {
  const { service, reply } = mockSlack("linked");
  const form = new URLSearchParams(command);
  form.set("channel_id", channel);
  form.set("text", "link " + issued.code.toLowerCase());
  const res = await post("commands", form.toString());
  expect(res.status).toBe(200);
  const { text } = ephemeral.parse(await res.json());
  expect(text).toContain("連携しました");
  expect(text).not.toContain(issued.code);
  expect(service).toHaveBeenCalledOnce();
  expect(service.mock.calls[0]?.[0].pathname).toBe("/rest/v1/rpc/fm_group_connector_slack_accept");
  expect(jsonBody(service.mock.calls[0]?.[1])).toEqual({
    p_workspace_id: "T1", p_slack_user_id: "U3", p_code_hash: await sha256Hex(issued.code),
  });
  expect(reply).not.toHaveBeenCalled();
});

it.each([["invalid", "確認"], ["limited", "しばらく"]])("link の %s をコードや本人情報を含めず本人だけに伝える", async (result, hint) => {
  mockSlack(result);
  const res = await post("commands", command + "&text=link+" + issued.code);
  const { text } = ephemeral.parse(await res.json());
  expect(text).toContain(hint);
  for (const value of [issued.code, groupId, "U3"]) expect(text).not.toContain(value);
});
