import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256Hex } from "../../src/hash";
import { conditionNoticeText } from "../../src/groups/notice";
import { decryptToken, encryptToken } from "../../src/connectors/slack";
import { env, fakeDb, request, userId, web } from "../groups/group-request";

const groupId = crypto.randomUUID();
const base = `/v1/groups/${groupId}/connectors/slack`;
const state = "d".repeat(64);
const bytes = crypto.getRandomValues(new Uint8Array(32));
const serviceKey = "service-fixture";
const bindings = { SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "fixture", SLACK_TOKEN_KEY: btoa(String.fromCharCode(...bytes)),
  BUTCHINGU_WEB_ORIGINS: web, SUPABASE_SERVICE_ROLE_KEY: serviceKey };
const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
const bot = { workspaceId: "T1", token: "test-credential" };
const cipher = await encryptToken(key, groupId, bot);
const grant = { access_token: bot.token, token_type: "bot", bot_user_id: "U1", team: { id: "T1", name: "Workspace" }, ok: true };
const visible = { provider: "slack", status: "active", workspace_name: "Workspace", channel_name: "first", revision: 3 };
const stored = [{ token_cipher: cipher, workspace_id: "T1", channel_id: "C1", revision: 3, disabled: false }];
const send = (method: string, path: string, body?: object, origin = web, extra: object = {}) =>
  request(method, path, body, { bindings: { ...bindings, ...extra }, origin });

function mockServices(rows: Record<string, unknown>, ...replies: Response[]) {
  const db = fakeDb(new Map(Object.entries(rows)));
  const dbFetch = fetch;
  const service = vi.fn((url: URL, init: RequestInit) => {
    expect(new Headers(init.headers).get("apikey")).toBe(serviceKey);
    if (url.pathname === "/rest/v1/rpc/fm_group_connector_disable") return Response.json(null);
    if (url.pathname === "/rest/v1/rpc/fm_group_connector_set_channel") return Response.json(null);
    if (url.pathname === "/rest/v1/rpc/fm_group_connector_complete") return Response.json(groupId);
    expect(url.pathname).toBe("/rest/v1/rpc/fm_group_connector_target");
    const token = rows["service:token"];
    return token instanceof Response ? token : Response.json(token ?? stored);
  });
  const provider = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe("https://slack.com");
    expect(init.redirect).toBe("manual");
    const response = replies.shift();
    if (!response) return Promise.reject(new DOMException("Timeout", "TimeoutError"));
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.origin !== env.SUPABASE_URL) return provider(url, init);
    if (new Headers(init.headers).get("Authorization") === `Bearer ${serviceKey}`) return Promise.resolve(service(url, init));
    return dbFetch(input, init);
  });
  return { db, provider, service };
}
const dbPaths = (db: { mock: { calls: [URL, ...unknown[]][] } }) => db.mock.calls.map(([url]) => url.pathname.replace("/rest/v1/", ""));
const lastBody = (db: ReturnType<typeof fakeDb>, path: string) =>
  db.mock.calls.filter(([url]) => url.pathname === "/rest/v1/" + path).at(-1)?.[1].body;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("32バイトの state は URL に、ハッシュだけを DB に渡す", async () => {
  const { db } = mockServices({ "rpc/fm_group_connector_begin": new Date().toISOString() });
  const res = await send("POST", base + "/install");
  expect(res.status).toBe(200);
  const url = new URL(z.object({ url: z.url() }).parse(await res.json()).url);
  const value = url.searchParams.get("state") ?? "";
  expect(value).toMatch(/^[0-9a-f]{64}$/u);
  expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
  expect(Object.fromEntries(url.searchParams)).toEqual({ state: value, client_id: "client", scope: "chat:write,channels:read,groups:read,commands",
    redirect_uri: web + "/slack/callback" });
  expect(db.mock.calls[0]?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_provider: "slack", p_state_hash: await sha256Hex(value) }));
});

it("設定不足と許可外 Origin では DB・Slack に渡さない", async () => {
  const { db, provider, service } = mockServices({});
  for (const [method, path] of [["GET", base], ["POST", base + "/install"]] as const) {
    const res = await request(method, path);
    expect([res.status, await res.json()]).toEqual([503, { error: "slack_not_configured" }]);
  }
  for (const origin of ["", "https://unexpected.invalid"]) {
    expect((await send("POST", base + "/install", undefined, origin)).status).toBe(400);
    expect((await send("POST", "/v1/groups/connectors/slack/complete", { code: "example", state }, origin)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
});

it("service role の鍵が無いと、送信・解除・チャンネルの照会は DB と Slack に渡さず 503", async () => {
  const { db, provider, service } = mockServices({});
  const missing = { SUPABASE_SERVICE_ROLE_KEY: undefined };
  for (const [method, path, body] of [["POST", base + "/messages", { sendId: crypto.randomUUID(), revision: 3, text: "見送ります。" }],
    ["DELETE", base, undefined], ["GET", base + "/channels", undefined]] as const) {
    const res = await send(method, path, body, web, missing);
    expect([res.status, await res.json()]).toEqual([503, { error: "slack_not_configured" }]);
  }
  expect(db).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

const message = (text = "今回は参加を見送ります。", sendId: string = crypto.randomUUID()) => ({ sendId, revision: 3, text });
const stateRows = { "rpc/fm_group_connector_state_group": groupId };
const complete = () => send("POST", "/v1/groups/connectors/slack/complete", { code: "example-code", state });
it("state・送信権限を DB が拒んだら Slack を呼ばず、応答やログに入力を出さない", async () => {
  const db = fakeDb({ message: "sensitive database detail" }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect((await complete()).status).toBe(403);
  const res = await send("POST", base + "/messages", message("私用の文面"));
  expect([res.status, await res.json()]).toEqual([403, { error: "forbidden" }]);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_connector_state_group", "fm_profiles"]);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_connector_state_group", 403], ["PostgREST", "fm_profiles", 403]]);
});

it("導入のコールバックで本人の JWT での state・owner の確認が通らなければ、Slack も service role の窓口も呼ばない", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { db, provider, service } = mockServices({});
  db.mockImplementation(() => Response.json({ message: "denied" }, { status: 403 }));
  expect((await complete()).status).toBe(403);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_connector_state_group"]);
  expect(provider).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
});

it.each([
  ["bad_redirect_uri", "slack_redirect_mismatch"],
  ["oauth_authorization_url_mismatch", "slack_redirect_mismatch"],
  ["invalid_code", "slack_code_expired"],
  ["code_already_used", "slack_code_expired"],
  ["bad_client_secret", "slack_app_misconfigured"],
  ["invalid_client_id", "slack_app_misconfigured"],
  ["something_new", "slack_request_failed"],
])("導入で Slack が %s と断ったら、直す場所が分かる %s を返し、保存しない", async (slackError, code) => {
  const { provider, service } = mockServices(stateRows, Response.json({ ok: false, error: slackError }));
  const res = await complete();
  expect([res.status, await res.json()]).toEqual([502, { error: code }]);
  expect(provider).toHaveBeenCalledOnce();
  expect(service).not.toHaveBeenCalled();
});

it("正しい Bot を確かめてから、グループに結び付けた暗号文だけを service role の窓口で本人の ID と一緒に保存する", async () => {
  const { db, provider, service } = mockServices(stateRows, Response.json(grant),
    Response.json({ ok: true, team_id: "T1", user_id: "U1" }));
  const res = await complete();
  expect([res.status, await res.json()]).toEqual([200, { group_id: groupId }]);
  expect(provider.mock.calls.map(([url]) => url.pathname)).toEqual(["/api/oauth.v2.access", "/api/auth.test"]);
  const oauth = provider.mock.calls[0]?.[1];
  expect(new Headers(oauth?.headers).get("Authorization")).toBe(`Basic ${btoa("client:fixture")}`);
  expect(oauth?.body instanceof URLSearchParams && oauth.body.toString()).toBe(new URLSearchParams({ code: "example-code", redirect_uri: web + "/slack/callback" }).toString());
  expect(new Headers(provider.mock.calls[1]?.[1].headers).get("Authorization")).toBe("Bearer " + bot.token);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_connector_state_group"]);
  expect(dbPaths(service)).toEqual(["rpc/fm_group_connector_complete"]);
  const body = service.mock.calls[0]?.[1].body;
  if (typeof body !== "string") throw new Error("missing completion");
  expect(body).not.toContain(bot.token);
  const args = z.object({ p_user_id: z.string(), p_token_cipher: z.string(), p_state_hash: z.string(),
    p_workspace_id: z.string(), p_bot_user_id: z.string() }).parse(JSON.parse(body));
  expect(args).toMatchObject({ p_user_id: userId, p_state_hash: await sha256Hex(state), p_workspace_id: "T1", p_bot_user_id: "U1" });
  expect(await decryptToken(key, groupId, args.p_token_cipher)).toEqual(bot);
  await expect(decryptToken(key, crypto.randomUUID(), args.p_token_cipher)).rejects.toThrow("invalid_slack_token");
});

it.each([["bot","T2","U1"], ["bot","T1","U2"], ["user","T1","U1"]])("Bot の照合失敗時に保存しない（complete を呼ばない） %s %s %s",
  async (token_type, team_id, user_id) => {
    const { db, service } = mockServices(stateRows, Response.json({ ...grant, token_type }), Response.json({ ok: true, team_id, user_id }));
    expect((await complete()).status).toBe(502);
    expect(db).toHaveBeenCalledTimes(1);
    expect(service).not.toHaveBeenCalled();
  });

const connected = { fm_group_connector_connections: [visible], "rpc/fm_group_role": "owner" };
it("接続情報は接続済みか・provider・ワークスペース名・投稿先の名前・照合用の revision だけを返す", async () => {
  const { db } = mockServices({ ...connected, "rpc/fm_group_role": "member" });
  const res = await send("GET", base);
  expect(await res.json()).toEqual({ connected: true, provider: "slack", workspace_name: "Workspace", channel_name: "first",
    revision: 3, status: "active" });
  expect(db.mock.calls[1]?.[0].searchParams.get("select")).toBe("provider,status,workspace_name,channel_name,revision");
  mockServices({ ...connected, fm_group_connector_connections: [{ ...visible, status: "revoked" }] });
  expect(await (await send("GET", base)).json()).toMatchObject({ status: "reconnect_required" });
  mockServices({ ...connected, fm_group_connector_connections: [] });
  expect(await (await send("GET", base)).json()).toEqual({ provider: "slack", connected: false, status: "disconnected" });
});

it("チャンネルを全ページ取得し、owner 以外は照会できない", async () => {
  const channels = [{ id: "C1", name: "first" }, { id: "G2", name: "private" }];
  const services = mockServices(connected,
    Response.json({ ok: true, channels: channels.slice(0, 1), response_metadata: { next_cursor: "page2" } }),
    Response.json({ ok: true, channels: channels.slice(1) }));
  expect(await (await send("GET", base + "/channels")).json()).toEqual({ channels, selected_id: "C1", revision: 3 });
  expect(services.provider.mock.calls[1]?.[0].searchParams.get("cursor")).toBe("page2");
  expect(services.provider.mock.calls[0]?.[0].searchParams.get("types")).toBe("public_channel,private_channel");
  expect(services.service).toHaveBeenCalledOnce();
  const { provider, service } = mockServices({ "rpc/fm_group_role": "member" });
  expect((await send("GET", base + "/channels")).status).toBe(403);
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("チャンネルの照会でトークンの失効が返ったら、owner を確かめたうえで、トークンと一緒に読んだ revision の接続だけを service role で無効にする", async () => {
  const { db, service } = mockServices({ ...connected, "service:token": [{ ...stored[0], revision: 7 }] },
    Response.json({ ok: false, error: "token_revoked" }));
  const res = await send("GET", base + "/channels");
  expect([res.status, await res.json()]).toEqual([409, { error: "slack_reconnect_required" }]);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_role"]);
  expect(dbPaths(service)).toEqual(["rpc/fm_group_connector_target", "rpc/fm_group_connector_disable"]);
  expect(service.mock.calls[1]?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_provider: "slack", p_revision: 7 }));
});

it("投稿先は参加中のチャンネルから選び、Slack の名前を保存する", async () => {
  const selected = { channel_id: "C1", revision: 6 };
  const { db, service } = mockServices({ ...connected, "service:token": [{ ...stored[0], revision: 6 }] },
    Response.json({ ok: true, channels: [{ id: "C1", name: "first" }] }));
  expect((await send("PUT", base + "/channel", selected)).status).toBe(204);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_role"]);
  expect(dbPaths(service)).toEqual(["rpc/fm_group_connector_target", "rpc/fm_group_connector_set_channel"]);
  // 一覧を読んだトークンの revision と、本人の ID を一緒に渡す。
  expect(service.mock.calls[1]?.[1].body).toBe(JSON.stringify({ p_provider: "slack", p_user_id: userId, p_group_id: groupId, p_revision: 6,
    p_channel_id: "C1", p_channel_name: "first" }));
});

it("投稿先の設定: Slack の一覧に無いチャンネル ID は 400 で、set_channel を呼ばない", async () => {
  const { service } = mockServices(connected, Response.json({ ok: true, channels: [{ id: "C2", name: "other" }] }));
  const res = await send("PUT", base + "/channel", { channel_id: "C9", revision: 3 });
  expect([res.status, await res.json()]).toEqual([400, { error: "invalid_slack_channel" }]);
  expect(dbPaths(service)).toEqual(["rpc/fm_group_connector_target"]);
});

it("投稿先の設定: 本人の JWT で owner と確かめられなければ、service role の窓口も Slack も呼ばない", async () => {
  const { provider, service } = mockServices({ "rpc/fm_group_role": "member" });
  expect((await send("PUT", base + "/channel", { channel_id: "C1", revision: 3 })).status).toBe(403);
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

const begun = (result: string, extra: object = {}) =>
  ({ "rpc/fm_group_connector_send_begin": [{ result, channel_name: "first", revision: 3, disabled: false, ...extra }] });
const sending = { ...begun("send"), "rpc/fm_group_connector_send_finish": null, fm_profiles: [{ display_name: "サンプル" }], ...connected };
const finishResult = (db: ReturnType<typeof fakeDb>) => {
  const body = lastBody(db, "rpc/fm_group_connector_send_finish");
  return typeof body === "string" ? z.object({ p_result: z.string() }).parse(JSON.parse(body)).p_result : null;
};

it("送信は確かめた投稿先に1回だけ、送り主の表示名を付けて送り、記録に結果を残す", async () => {
  const text = "あ".repeat(2000);
  const sendId = crypto.randomUUID();
  const { db, provider, service } = mockServices(sending, Response.json({ ok: true }));
  expect((await send("POST", base + "/messages", message(text, sendId))).status).toBe(204);
  expect(provider).toHaveBeenCalledOnce();
  expect(provider.mock.calls[0]?.[0].pathname).toBe("/api/chat.postMessage");
  const body = provider.mock.calls[0]?.[1].body;
  expect(typeof body === "string" && JSON.parse(body)).toMatchObject({ channel: "C1",
    text: `サンプル さんからの連絡（ブッチングから送信）\n${text}`, mrkdwn: false });
  expect(dbPaths(db)).toEqual(["fm_profiles", "rpc/fm_group_connector_send_begin", "rpc/fm_group_connector_send_finish"]);
  expect(db.mock.calls[0]?.[0].search).toBe(`?user_id=eq.${userId}&select=display_name`);
  expect(lastBody(db, "rpc/fm_group_connector_send_begin")).toBe(JSON.stringify({ p_group_id: groupId, p_provider: "slack", p_send_id: sendId, p_revision: 3 }));
  expect(lastBody(db, "rpc/fm_group_connector_send_finish")).toBe(JSON.stringify({ p_provider: "slack", p_send_id: sendId, p_result: "sent" }));
  expect(dbPaths(service)).toEqual(["rpc/fm_group_connector_target"]);
  for (const invalid of ["", " ", text + "あ"]) expect((await send("POST", base + "/messages", message(invalid))).status).toBe(400);
  expect(provider).toHaveBeenCalledOnce();
});

it.each([1, 3])("会議の完了記録が %i 回失敗しても投稿を繰り返さず、完了記録だけを再試行する", async failures => {
  const meeting = {
    title: "進行の相談", start_at: "2026-12-29T14:30:00Z", end_at: "2026-12-29T15:30:00Z", action_id: crypto.randomUUID(),
  };
  const input = { ...message(), meetingId: crypto.randomUUID(), kind: "async" };
  const { db, provider } = mockServices({ ...sending, ...begun("send", { meeting }) }, Response.json({ ok: true }));
  const respond = db.getMockImplementation();
  if (!respond) throw new Error("missing DB fixture");
  let attempts = 0;
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_group_connector_send_finish") && ++attempts <= failures) {
      return new Response(null, { status: 503 });
    }
    return respond(url, init);
  });
  const res = await send("POST", base + "/messages", input);
  expect(res.status).toBe(failures === 1 ? 204 : 502);
  expect(attempts).toBe(failures === 1 ? 2 : 3);
  expect(provider).toHaveBeenCalledOnce();
  expect(finishResult(db)).toBe("sent");
});

it("会議付きの連絡は題名・日時を示し、受信者自身の出欠を確認してから変えるボタンを付ける", async () => {
  const meeting = {
    title: "進行の相談", start_at: "2026-12-29T14:30:00Z", end_at: "2026-12-29T15:30:00Z", action_id: crypto.randomUUID(),
  };
  const input = { ...message("<!channel> " + "&".repeat(1989)), meetingId: crypto.randomUUID(), kind: "async" };
  const { provider, db } = mockServices({ ...sending, ...begun("send", { meeting }) }, Response.json({ ok: true }));
  const res = await send("POST", base + "/messages", input, web, { SLACK_SIGNING_SECRET: crypto.randomUUID() });
  expect([res.status, finishResult(db)]).toEqual([204, "sent"]);
  const body = z.string().parse(provider.mock.calls[0]?.[1].body);
  const posted = z.object({ text: z.string(), blocks: z.array(z.unknown()) }).parse(JSON.parse(body));
  expect(posted.text).toContain("会議「進行の相談」 2026-12-29 23:30〜2026-12-30 00:30（Asia/Tokyo）");
  const sections = z.array(z.object({
    type: z.literal("section"), text: z.object({ type: z.literal("plain_text"), text: z.string().max(3000) }),
  })).parse(posted.blocks.slice(0, -1));
  expect(sections.map(block => block.text.text).join("")).toBe(posted.text);
  expect(posted.blocks.at(-1)).toMatchObject({ type: "actions", elements: [
    { action_id: "meeting_ack", text: { text: "了解" }, value: meeting.action_id,
      confirm: { text: { text: "この会議のあなたの出欠を「出席」に変更します。" } } },
    { action_id: "meeting_alternative", text: { text: "代わりの案" }, value: meeting.action_id,
      confirm: { text: { text: "この会議のあなたの出欠を「非同期」に変更します。" } } },
  ] });
  for (const hidden of ["<!channel>", input.sendId, input.meetingId, groupId, userId]) expect(body).not.toContain(hidden);
});

it("受信の鍵が未設定のときも会議の参照を送り、応答できないボタンは付けない", async () => {
  const meeting = {
    title: "確認会", start_at: "2026-12-28T00:30:00Z", end_at: "2026-12-28T01:30:00Z", action_id: crypto.randomUUID(),
  };
  const { provider } = mockServices({ ...sending, ...begun("send", { meeting }) }, Response.json({ ok: true }));
  const input = { ...message(), meetingId: crypto.randomUUID(), kind: "decline" };
  expect((await send("POST", base + "/messages", input)).status).toBe(204);
  const body = z.string().parse(provider.mock.calls[0]?.[1].body);
  expect(body).toContain("会議「確認会」");
  expect(body).not.toContain("blocks");
  expect(body).not.toContain(meeting.action_id);
});

it("表示名と本文の Slack 記法は無害にし、表示名が空なら「メンバー」にする", async () => {
  const text = "<!channel> <!here> <@U123> <https://example.invalid|ここ> & 見送ります";
  const { provider } = mockServices({ ...sending, fm_profiles: [{ display_name: "<!everyone>" }] }, Response.json({ ok: true }));
  expect((await send("POST", base + "/messages", message(text))).status).toBe(204);
  const body = provider.mock.calls[0]?.[1].body;
  const posted = z.object({ text: z.string() }).parse(JSON.parse(typeof body === "string" ? body : "{}")).text;
  for (const raw of ["<!channel>", "<!here>", "<@U123>", "<https://", "<!everyone>", "<", ">"]) expect(posted).not.toContain(raw);
  expect(posted).toBe("&lt;!everyone&gt; さんからの連絡（ブッチングから送信）\n"
    + "&lt;!channel&gt; &lt;!here&gt; &lt;@U123&gt; &lt;https://example.invalid|ここ&gt; &amp; 見送ります");
  for (const profiles of [[{ display_name: "  " }], []]) {
    const empty = mockServices({ ...sending, fm_profiles: profiles }, Response.json({ ok: true }));
    expect((await send("POST", base + "/messages", message("見送ります。"))).status).toBe(204);
    const sent = empty.provider.mock.calls[0]?.[1].body;
    expect(typeof sent === "string" && JSON.parse(sent)).toMatchObject({ text: "メンバー さんからの連絡（ブッチングから送信）\n見送ります。" });
  }
});

it("回数の上限を超えたら、DB と Slack に渡す前に 429", async () => {
  const limit = vi.fn(() => Promise.resolve({ success: false }));
  const { db, provider, service } = mockServices(sending);
  const res = await send("POST", base + "/messages", message(), web, { GROUP_LIMITER: { limit } });
  expect([res.status, await res.json()]).toEqual([429, { error: "rate_limited" }]);
  expect(limit).toHaveBeenCalledWith({ key: `slack-send:${userId}` });
  expect(db).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it.each([["sent", 204, null], ["sending", 409, { error: "slack_send_in_progress" }], ["failed", 502, { error: "slack_request_failed" }],
  ["unknown", 502, { error: "slack_delivery_unknown" }]] as const)(
  "同じ送信操作の ID の2回目は Slack に送らず、1回目の結果を返す %s", async (result, status, error) => {
    const { db, provider, service } = mockServices({ ...sending, ...begun(result) });
    const res = await send("POST", base + "/messages", message());
    expect(res.status).toBe(status);
    if (error) expect(await res.json()).toEqual(error);
    expect(provider).not.toHaveBeenCalled();
    expect(service).not.toHaveBeenCalled();
    expect(dbPaths(db)).not.toContain("rpc/fm_group_connector_send_finish");
  });

it("接続・投稿先・revision が画面と合わなければ送らず、いまの投稿先を返す", async () => {
  const changed = mockServices({ ...sending, ...begun("rejected_changed", { channel_name: "next", revision: 4 }) });
  const res = await send("POST", base + "/messages", message());
  expect([res.status, await res.json()]).toEqual([409, { error: "slack_destination_changed",
    destination: { channel_name: "next", revision: 4 } }]);
  expect(changed.provider).not.toHaveBeenCalled();
  expect(changed.service).not.toHaveBeenCalled();
  const gone = mockServices({ ...sending, ...begun("rejected_changed", { channel_name: null, revision: null }) });
  expect(await (await send("POST", base + "/messages", message())).json()).toEqual({ error: "slack_destination_changed", destination: null });
  expect(gone.provider).not.toHaveBeenCalled();
  const disabled = mockServices({ ...sending, ...begun("rejected_changed", { disabled: true }) });
  const off = await send("POST", base + "/messages", message());
  expect([off.status, await off.json()]).toEqual([409, { error: "slack_reconnect_required" }]);
  expect(disabled.provider).not.toHaveBeenCalled();
  expect(disabled.service).not.toHaveBeenCalled();
});

it("照合のあとに投稿先が変わったら送らず、記録は rejected_changed", async () => {
  const { db, provider } = mockServices({ ...sending, "service:token": [{ ...stored[0], revision: 4 }],
    fm_group_connector_connections: [{ ...visible, channel_name: "next", revision: 4 }] });
  const res = await send("POST", base + "/messages", message());
  expect([res.status, await res.json()]).toEqual([409, { error: "slack_destination_changed",
    destination: { channel_name: "next", revision: 4 } }]);
  expect(provider).not.toHaveBeenCalled();
  expect(finishResult(db)).toBe("rejected_changed");
});

it.each(["5xx", "timeout"])("投稿の結果が不明なら unknown を記録し、再送しない %s", async failure => {
  const { db, provider } = mockServices(sending, ...(failure === "5xx" ? [new Response(null, { status: 503 })] : []));
  const res = await send("POST", base + "/messages", message());
  expect([res.status, await res.json()]).toEqual([502, { error: "slack_delivery_unknown" }]);
  expect(provider).toHaveBeenCalledOnce();
  expect(finishResult(db)).toBe("unknown");
});

it.each(["token_revoked", "invalid_auth", "account_inactive", "not_authed"])(
  "Slack がトークンの失効 %s を返したら、記録は failed、接続は service role で無効にして再接続を求める", async error => {
    const { db, provider, service } = mockServices({ ...sending, "service:token": [{ ...stored[0], revision: 5 }] },
      Response.json({ ok: false, error }));
    const res = await send("POST", base + "/messages", { ...message(), revision: 5 });
    expect([res.status, await res.json()]).toEqual([409, { error: "slack_reconnect_required" }]);
    expect(provider).toHaveBeenCalledOnce();
    expect(finishResult(db)).toBe("failed");
    expect(dbPaths(db)).not.toContain("rpc/fm_group_connector_disable");
    expect(dbPaths(service)).toEqual(["rpc/fm_group_connector_target", "rpc/fm_group_connector_disable"]);
    expect(service.mock.calls[1]?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_provider: "slack", p_revision: 5 }));
  });

it("送信の照合を DB が拒んだら、接続の無効化も暗号文の読み出しもしない", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { db, provider, service } = mockServices(sending);
  db.mockImplementation((url: URL) => url.pathname.endsWith("/fm_group_connector_send_begin")
    ? Response.json({ message: "denied" }, { status: 403 }) : Response.json(sending.fm_profiles));
  expect((await send("POST", base + "/messages", message())).status).toBe(403);
  expect(dbPaths(db)).toEqual(["fm_profiles", "rpc/fm_group_connector_send_begin"]);
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("Slack の 429 は Retry-After の秒数を返し、待って再送しない", async () => {
  const { db, provider } = mockServices(sending, new Response(null, { status: 429, headers: { "Retry-After": "30" } }));
  const res = await send("POST", base + "/messages", message());
  expect([res.status, res.headers.get("Retry-After"), await res.json()])
    .toEqual([429, "30", { error: "slack_rate_limited", retry_after: 30 }]);
  expect(provider).toHaveBeenCalledOnce();
  expect(finishResult(db)).toBe("failed");
});

it("本文と照合の値だけを受け、余分な項目を拒む", async () => {
  const { db, provider } = mockServices(sending);
  const valid = message();
  for (const body of [{ ...valid, text: 1 }, { ...valid, text: null }, {}, { text: "見送ります。" }, { ...valid, sendId: "x" },
    { ...valid, revision: 0 }, { ...valid, revision: "3" }, { ...valid, channel: "C2" }, { ...valid, channelId: "C1" }]) {
    expect((await send("POST", base + "/messages", body)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("Slack が拒んだら、トークン・本文・Slack の応答本文を応答・ログに出さない", async () => {
  const detail = "channel_not_found sensitive-slack-detail";
  const text = "私用の文面です。";
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { db, provider } = mockServices(sending, Response.json({ ok: false, error: detail }));
  const res = await send("POST", base + "/messages", message(text));
  const body = await res.text();
  expect([res.status, JSON.parse(body)]).toEqual([502, { error: "slack_request_failed" }]);
  expect(provider).toHaveBeenCalledOnce();
  expect(finishResult(db)).toBe("failed");
  expect(lastBody(db, "rpc/fm_group_connector_send_finish")).not.toContain(text);
  const logged = JSON.stringify([log.mock.calls, warn.mock.calls]);
  for (const secret of [bot.token, cipher, detail, text, serviceKey]) {
    expect(body).not.toContain(secret);
    expect(logged).not.toContain(secret);
  }
});

const disconnecting = { "rpc/fm_group_role": "owner", "rpc/fm_group_connector_disconnect": true };
it("解除は owner を確かめてから暗号文を取り出し、読んだ revision の接続を DB から消して Slack のトークンを失効させる", async () => {
  const { db, provider, service } = mockServices(disconnecting, Response.json({ ok: true, revoked: true }));
  expect((await send("DELETE", base)).status).toBe(204);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_role", "rpc/fm_group_connector_disconnect"]);
  expect(lastBody(db, "rpc/fm_group_role")).toBe(JSON.stringify({ p_group_id: groupId, p_write: false }));
  expect(lastBody(db, "rpc/fm_group_connector_disconnect")).toBe(JSON.stringify({ p_group_id: groupId, p_provider: "slack", p_revision: 3 }));
  expect(service).toHaveBeenCalledOnce();
  expect(provider.mock.calls.map(([url]) => url.pathname)).toEqual(["/api/auth.revoke"]);
  expect(new Headers(provider.mock.calls[0]?.[1].headers).get("Authorization")).toBe("Bearer " + bot.token);
});

// 同じワークスペースを複数のグループが同じ Bot でつなげる。失効させてよいか（ほかのグループの有効な接続が無いか）は DB が返す。
// 他グループの接続が無効（disabled）なだけなら、DB は true を返す（group_slack.sql で確かめる）。
it.each([
  ["ほかのグループに同じワークスペースの有効な接続が残る", false, 0],
  ["最後の1件", true, 1],
] as const)("解除: %s なら、DB の答え（%s）のとおり auth.revoke を %i 回呼ぶ", async (_case, revocable, revokes) => {
  const { db, provider } = mockServices({ ...disconnecting, "rpc/fm_group_connector_disconnect": revocable },
    Response.json({ ok: true, revoked: true }));
  expect((await send("DELETE", base)).status).toBe(204);
  expect(dbPaths(db)).toContain("rpc/fm_group_connector_disconnect");
  expect(provider.mock.calls.filter(([url]) => url.pathname === "/api/auth.revoke")).toHaveLength(revokes);
});

// 同じワークスペースの2グループの同時の解除。DB はワークスペースのロックで直列にし、ちょうど1つだけ true を返す
// （group_slack_concurrent.sql で確かめる）。API はその答えのとおり、auth.revoke を合わせて1回だけ呼ぶ。
it("解除: 同じワークスペースの2グループを同時に解除しても、auth.revoke は合わせて1回", async () => {
  const otherGroup = crypto.randomUUID();
  const ciphers = new Map([[groupId, cipher], [otherGroup, await encryptToken(key, otherGroup, bot)]]);
  const answers = [false, true];
  const { provider } = mockServices({ "rpc/fm_group_role": "owner" },
    Response.json({ ok: true, revoked: true }), Response.json({ ok: true, revoked: true }));
  const services = fetch;
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    const target = typeof init.body === "string" ? z.object({ p_group_id: z.string() }).parse(JSON.parse(init.body)).p_group_id : "";
    if (path === "/rest/v1/rpc/fm_group_connector_disconnect") return Promise.resolve(Response.json(answers.shift()));
    if (path === "/rest/v1/rpc/fm_group_connector_target") {
      return Promise.resolve(Response.json([{ ...stored[0], token_cipher: ciphers.get(target) }]));
    }
    return services(input, init);
  });
  const results = await Promise.all([groupId, otherGroup].map(async id => send("DELETE", `/v1/groups/${id}/connectors/slack`)));
  expect(results.map(res => res.status)).toEqual([204, 204]);
  expect(answers).toEqual([]);
  expect(provider.mock.calls.filter(([url]) => url.pathname === "/api/auth.revoke")).toHaveLength(1);
});

it("解除: 読んだ revision がいまの接続と合わない（間に再導入された）なら 409 で、Slack のトークンは失効させない", async () => {
  const { provider } = mockServices({ "rpc/fm_group_role": "owner" });
  const services = fetch;
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => new URL(input).pathname === "/rest/v1/rpc/fm_group_connector_disconnect"
    ? Promise.resolve(Response.json({ code: "PT409", message: "slack connection changed" }, { status: 409 }))
    : services(input, init));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await send("DELETE", base);
  expect([res.status, await res.json()]).toEqual([409, { error: "conflict" }]);
  expect(provider).not.toHaveBeenCalled();
});

it.each([
  ["Slack の失効が失敗", {}, [Response.json({ ok: false, error: "sensitive-slack-detail" })]],
  ["Slack に届かない", {}, []],
  ["復号できない", { "service:token": [{ ...stored[0], token_cipher: "broken.cipher" }] }, []],
  ["暗号文が無い", { "service:token": [] }, []],
] as const)("解除は %s ときも DB から消して 204、トークンをログに出さない", async (_case, rows, replies) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { db } = mockServices({ ...disconnecting, ...rows }, ...replies);
  const res = await send("DELETE", base);
  expect(res.status).toBe(204);
  expect(dbPaths(db)).toContain("rpc/fm_group_connector_disconnect");
  const logged = JSON.stringify(log.mock.calls);
  for (const secret of [bot.token, cipher, "sensitive-slack-detail", serviceKey]) expect(logged).not.toContain(secret);
});

it("解除: 暗号文の読み出し自体が失敗したら、revision なしで DB から消して 204、Slack のトークンは失効させない", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const failure = Response.json({ code: "XX000", message: "sensitive-service-detail" }, { status: 500 });
  const { db, provider, service } = mockServices({ ...disconnecting, "service:token": failure });
  const res = await send("DELETE", base);
  const body = await res.text();
  expect([res.status, body]).toEqual([204, ""]);
  expect(service).toHaveBeenCalledOnce();
  expect(dbPaths(db)).toEqual(["rpc/fm_group_role", "rpc/fm_group_connector_disconnect"]);
  expect(lastBody(db, "rpc/fm_group_connector_disconnect")).toBe(JSON.stringify({ p_group_id: groupId, p_provider: "slack", p_revision: null }));
  expect(provider).not.toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive-service-detail");
});

it("owner 以外は解除できず、暗号文も取り出さない", async () => {
  const { db, provider, service } = mockServices({ ...disconnecting, "rpc/fm_group_role": "member" });
  expect((await send("DELETE", base)).status).toBe(403);
  expect(dbPaths(db)).toEqual(["rpc/fm_group_role"]);
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

// voice.md（~/felsmata-design-harness/principles/voice.md）のチェック用の正規表現と、絵文字の検査。
const voiceForbidden = /！|!"|必ず|治す|診断|若返|寿命が伸び|唯一無二|世界初|老化を停止/u;
it("流れAの文面は「会議の参加は厳しいかも」と段階だけで、voice.md の禁止語・！・絵文字を含まない", () => {
  const text = conditionNoticeText("サンプル", "low");
  expect(text).toBe("サンプルさんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。");
  for (const word of ["回復", "戻", "良くな", "よくな", "見込", "明日", "睡眠", "心拍", "HRV", "予定", "軸", "点", "会議名"]) {
    expect(text).not.toContain(word);
  }
  expect(text).not.toMatch(/[0-9０-９]/u);
  expect(text).not.toMatch(voiceForbidden);
  expect(text).not.toMatch(/!|\p{Extended_Pictographic}/u);
});

it("流れAは low だけを受け、good・steady・未知の段階は例外にする", () => {
  for (const level of ["good", "steady", "unknown"]) expect(() => conditionNoticeText("サンプル", level as never)).toThrow();
});

it("流れAの表示名は Slack 記法を無害にする", () => {
  const text = conditionNoticeText("<!channel> & <@U1>", "low");
  expect(text.startsWith("メンバーさんは")).toBe(true);
  for (const raw of ["<!channel>", "<@U1>", "<", ">"]) expect(text).not.toContain(raw);
});
