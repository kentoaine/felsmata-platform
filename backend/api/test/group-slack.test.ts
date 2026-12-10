import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256Hex } from "../src/hash";
import { conditionNoticeText, decryptToken, encryptToken } from "../src/slack";
import { env, fakeDb, request, userId, web } from "./group-request";

const groupId = crypto.randomUUID();
const base = `/v1/groups/${groupId}/slack`;
const state = "d".repeat(64);
const bytes = crypto.getRandomValues(new Uint8Array(32));
const bindings = { SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "fixture", SLACK_TOKEN_KEY: btoa(String.fromCharCode(...bytes)),
  BUTCHINGU_WEB_ORIGINS: web };
const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
const bot = { workspaceId: "T1", token: "test-credential" };
const cipher = await encryptToken(key, groupId, bot);
const grant = { access_token: bot.token, token_type: "bot", bot_user_id: "U1", team: { id: "T1", name: "Workspace" }, ok: true };
const row = { group_id: groupId, workspace_id: "T1", workspace_name: "Workspace", bot_user_id: "U1",
  channel_id: "C1", channel_name: "first", installed_by: userId, updated_at: new Date().toISOString() };
const send = (method: string, path: string, body?: object, origin = web) => request(method, path, body, { bindings, origin });

function mockServices(rows: Record<string, unknown>, ...replies: Response[]) {
  const db = fakeDb(new Map(Object.entries(rows)));
  const dbFetch = fetch;
  const provider = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe("https://slack.com");
    expect(init.redirect).toBe("error");
    const response = replies.shift();
    if (!response) return Promise.reject(new DOMException("Timeout", "TimeoutError"));
    return Promise.resolve(response);
  });
  vi.stubGlobal("fetch", (input: string, init: RequestInit) =>
    new URL(input).origin === env.SUPABASE_URL ? dbFetch(input, init) : provider(new URL(input), init));
  return { db, provider };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("32バイトの state は URL に、ハッシュだけを DB に渡す", async () => {
  const { db } = mockServices({ "rpc/fm_group_slack_begin": null });
  const res = await send("POST", base + "/install");
  expect(res.status).toBe(200);
  const url = new URL(z.object({ url: z.url() }).parse(await res.json()).url);
  const value = url.searchParams.get("state") ?? "";
  expect(value).toMatch(/^[0-9a-f]{64}$/u);
  expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
  expect(Object.fromEntries(url.searchParams)).toEqual({ state: value, client_id: "client", scope: "chat:write,channels:read,groups:read",
    redirect_uri: web + "/slack/callback" });
  expect(db.mock.calls[0]?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_state_hash: await sha256Hex(value) }));
});

it("設定不足と許可外 Origin では DB・Slack に渡さない", async () => {
  const { db, provider } = mockServices({});
  for (const [method, path] of [["GET", base], ["POST", base + "/install"]] as const) {
    const res = await request(method, path);
    expect([res.status, await res.json()]).toEqual([503, { error: "slack_not_configured" }]);
  }
  for (const origin of ["", "https://unexpected.invalid"]) {
    expect((await send("POST", base + "/install", undefined, origin)).status).toBe(400);
    expect((await send("POST", "/v1/groups/slack/complete", { code: "example", state }, origin)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

const stateRows = { "rpc/fm_group_slack_state_group": groupId, "rpc/fm_group_slack_complete": groupId };
const complete = () => send("POST", "/v1/groups/slack/complete", { code: "example-code", state });
it("state・送信権限を DB が拒んだら Slack を呼ばず、応答やログに入力を出さない", async () => {
  const db = fakeDb({ message: "sensitive database detail" }, 403);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect((await complete()).status).toBe(403);
  const res = await send("POST", base + "/messages", { text: "私用の文面" });
  expect([res.status, await res.json()]).toEqual([403, { error: "forbidden" }]);
  expect(db.mock.calls.map(([url]) => url.pathname)).toEqual([
    "/rest/v1/rpc/fm_group_slack_state_group", "/rest/v1/rpc/fm_group_slack_token",
  ]);
  expect(log.mock.calls).toEqual([
    ["PostgREST", "fm_group_slack_state_group", 403], ["PostgREST", "fm_group_slack_token", 403],
  ]);
});

it("正しい Bot を確かめてからグループに結び付けた暗号文だけを保存する", async () => {
  const { db, provider } = mockServices(stateRows, Response.json(grant), Response.json({ ok: true, team_id: "T1", user_id: "U1" }));
  const res = await complete();
  expect([res.status, await res.json()]).toEqual([200, { group_id: groupId }]);
  expect(provider.mock.calls.map(([url]) => url.pathname)).toEqual(["/api/oauth.v2.access", "/api/auth.test"]);
  const oauth = provider.mock.calls[0]?.[1];
  expect(new Headers(oauth?.headers).get("Authorization")).toBe(`Basic ${btoa("client:fixture")}`);
  expect(oauth?.body instanceof URLSearchParams && oauth.body.toString()).toBe(new URLSearchParams({ code: "example-code", redirect_uri: web + "/slack/callback" }).toString());
  expect(new Headers(provider.mock.calls[1]?.[1].headers).get("Authorization")).toBe("Bearer " + bot.token);
  const body = db.mock.calls[1]?.[1].body;
  if (typeof body !== "string") throw new Error("missing completion");
  expect(body).not.toContain(bot.token);
  const args = z.object({ p_token_cipher: z.string(), p_state_hash: z.string() }).parse(JSON.parse(body));
  expect(args.p_state_hash).toBe(await sha256Hex(state));
  expect(await decryptToken(key, groupId, args.p_token_cipher)).toEqual(bot);
  await expect(decryptToken(key, crypto.randomUUID(), args.p_token_cipher)).rejects.toThrow("invalid_slack_token");
});

it.each([["bot","T2","U1"], ["bot","T1","U2"], ["user","T1","U1"]])("Bot の照合失敗時に保存しない %s %s %s",
  async (token_type, team_id, user_id) => {
    const { db } = mockServices(stateRows, Response.json({ ...grant, token_type }), Response.json({ ok: true, team_id, user_id }));
    expect((await complete()).status).toBe(502);
    expect(db).toHaveBeenCalledTimes(1);
  });

const connected = { "rpc/fm_group_slack_token": cipher, fm_group_slack_connections: [row], "rpc/fm_group_role": "owner" };
it("メンバーに公開する接続情報に暗号文を含めない", async () => {
  mockServices({ fm_group_slack_connections: [{ ...row, token_cipher: cipher }] });
  expect(await (await send("GET", base)).json()).toEqual(row);
  mockServices({ fm_group_slack_connections: [] });
  expect(await (await send("GET", base)).json()).toEqual({ connected: false });
});

it("チャンネルを全ページ取得し、owner 以外は照会できない", async () => {
  const channels = [{ id: "C1", name: "first" }, { id: "G2", name: "private" }];
  const services = mockServices(connected,
    Response.json({ ok: true, channels: channels.slice(0, 1), response_metadata: { next_cursor: "page2" } }),
    Response.json({ ok: true, channels: channels.slice(1) }));
  expect(await (await send("GET", base + "/channels")).json()).toEqual({ channels });
  expect(services.provider.mock.calls[1]?.[0].searchParams.get("cursor")).toBe("page2");
  expect(services.provider.mock.calls[0]?.[0].searchParams.get("types")).toBe("public_channel,private_channel");
  const { provider } = mockServices({ "rpc/fm_group_role": "member" });
  expect((await send("GET", base + "/channels")).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
});

it("投稿先は参加中のチャンネルから選び、Slack の名前を保存する", async () => {
  const selected = { channel_id: "C1", channel_name: "old-name" };
  const { db } = mockServices({ ...connected, "rpc/fm_group_slack_set_channel": null },
    Response.json({ ok: true, channels: [{ id: "C1", name: "first" }] }));
  expect((await send("PUT", base + "/channel", selected)).status).toBe(204);
  expect(db.mock.calls.at(-1)?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_channel_id: "C1", p_channel_name: "first" }));
  mockServices(connected, Response.json({ ok: true, channels: [] }));
  expect((await send("PUT", base + "/channel", selected)).status).toBe(400);
});

it("送信は設定済みのチャンネルに1回だけ。未設定・不正な本文では送信しない", async () => {
  const text = "あ".repeat(2000);
  const { provider } = mockServices(connected, Response.json({ ok: true }));
  expect((await send("POST", base + "/messages", { text })).status).toBe(204);
  expect(provider).toHaveBeenCalledOnce();
  expect(provider.mock.calls[0]?.[0].pathname).toBe("/api/chat.postMessage");
  const body = provider.mock.calls[0]?.[1].body;
  expect(typeof body === "string" && JSON.parse(body)).toMatchObject({ channel: "C1", text });
  const empty = mockServices({ ...connected, fm_group_slack_connections: [{ ...row, channel_id: null, channel_name: null }] });
  expect((await send("POST", base + "/messages", { text })).status).toBe(409);
  for (const invalid of ["", " ", text + "あ"]) expect((await send("POST", base + "/messages", { text: invalid })).status).toBe(400);
  expect(empty.provider).not.toHaveBeenCalled();
});

it.each(["5xx", "timeout"])("投稿の結果が不明なら再送しない %s", async failure => {
  const { provider } = mockServices(connected, ...(failure === "5xx" ? [new Response(null, { status: 503 })] : []));
  const res = await send("POST", base + "/messages", { text: "今回は参加を見送ります。" });
  expect([res.status, await res.json()]).toEqual([502, { error: "slack_delivery_unknown" }]);
  expect(provider).toHaveBeenCalledOnce();
});

it.each([["low", "余裕は少なめ"], ["steady", "いつもどおり"], ["good", "余裕あり"]] as const)(
  "流れAの文面は参加の一言とコンディションの段階だけ %s", (level, label) => {
    const text = conditionNoticeText("サンプル", level);
    expect(text).toBe(`サンプルさんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『${label}』です。`);
    for (const word of ["回復", "戻", "良くな", "よくな", "見込", "明日", "睡眠", "心拍", "HRV", "予定", "軸", "点", "会議名"]) {
      expect(text).not.toContain(word);
    }
    expect(text).not.toMatch(/[0-9０-９]/u);
  });

it("流れAの段階は決まった語彙以外を受けない", () => {
  expect(() => conditionNoticeText("サンプル", "unknown" as never)).toThrow();
});

it("未接続のグループでは送らない", async () => {
  const { provider } = mockServices({ ...connected, "rpc/fm_group_slack_token": null });
  const res = await send("POST", base + "/messages", { text: "今回は参加を見送ります。" });
  expect([res.status, await res.json()]).toEqual([409, { error: "slack_not_connected" }]);
  expect(provider).not.toHaveBeenCalled();
});

it("本文は文字列だけを受け、余分な項目を拒む", async () => {
  const { db, provider } = mockServices(connected);
  for (const body of [{ text: 1 }, { text: null }, {}, { text: "見送ります。", channel: "C2" }]) {
    expect((await send("POST", base + "/messages", body)).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("Slack が拒んだら、トークンと Slack の応答本文を応答・ログに出さない", async () => {
  const detail = "channel_not_found sensitive-slack-detail";
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { provider } = mockServices(connected, Response.json({ ok: false, error: detail }));
  const res = await send("POST", base + "/messages", { text: "今回は参加を見送ります。" });
  const body = await res.text();
  expect([res.status, JSON.parse(body)]).toEqual([502, { error: "slack_request_failed" }]);
  expect(provider).toHaveBeenCalledOnce();
  const logged = JSON.stringify(log.mock.calls);
  for (const secret of [bot.token, cipher, detail]) {
    expect(body).not.toContain(secret);
    expect(logged).not.toContain(secret);
  }
});
