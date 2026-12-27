import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { provider } from "../../src/connectors/connector";
import { encryptToken } from "../../src/connectors/slack";
import { bodyOf, chat, credentials, groupId, target } from "../connectors/connector-request";
import { background, env, fakeDb, request, userId, web } from "./group-request";

const bytes = crypto.getRandomValues(new Uint8Array(32));
const bindings = {
  ...credentials, SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: crypto.randomUUID(),
  SLACK_TOKEN_KEY: btoa(String.fromCharCode(...bytes)), SLACK_SIGNING_SECRET: crypto.randomUUID(),
};
const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
const cipher = await encryptToken(key, groupId, { workspaceId: "T1", token: crypto.randomUUID() });
const taskId = crypto.randomUUID();
const path = "/v1/groups/" + groupId + "/tasks/" + taskId + "/requests";
const input = { id: crypto.randomUUID(), user_id: crypto.randomUUID() };
const notice = {
  ...target, title: "資料の確認", due_at: "2026-12-28", recipient: input.user_id.slice(0, 8),
  slack_user_id: null, action_id: crypto.randomUUID(),
};
const slack = { ...notice, token_cipher: cipher, workspace_id: "T1", channel_id: "C1", slack_user_id: "U2" };
const line = { ...notice, workspace_id: chat, channel_id: chat };
const destinations = { slack: [slack], discord: [notice], line: [line] };
const claim = "/rest/v1/rpc/fm_group_task_notice";
const disable = "/rest/v1/rpc/fm_group_connector_disable";

function mocks(rows: Record<string, unknown> = destinations, userStatus = 200) {
  const user = fakeDb(input.id, userStatus);
  const dbFetch = fetch;
  const service = vi.fn((url: URL, init: RequestInit) => {
    if (url.pathname !== claim) return new Response(null, { status: 204 });
    const { p_provider } = z.object({ p_provider: provider }).parse(JSON.parse(z.string().parse(init.body)));
    return Response.json(rows[p_provider] ?? []);
  });
  const post = vi.fn((url: URL, init: RequestInit) => {
    if (init.redirect !== "manual") throw new Error("unexpected redirect");
    if (url.origin === "https://slack.com") return Response.json({ ok: true });
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.origin !== env.SUPABASE_URL) return Promise.resolve(post(url, init));
    if (new Headers(init.headers).get("Authorization") === "Bearer " + credentials.SUPABASE_SERVICE_ROLE_KEY) {
      return Promise.resolve(service(url, init));
    }
    return dbFetch(input, init);
  });
  return { user, service, post };
}

async function create(extra: object = {}) {
  const work = background();
  const res = await request("POST", path, input, { bindings: { ...bindings, ...extra }, ctx: work.ctx });
  expect([res.status, await res.json()]).toEqual([201, { id: input.id, status: "pending" }]);
  await work.finish();
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("担当依頼が上限を超えたら作成も通知もせず 429 を返す", async () => {
  const { user, service, post } = mocks();
  const limit = vi.fn(() => Promise.resolve({ success: false }));
  const work = background();
  const res = await request("POST", path, input, { bindings: { ...bindings, GROUP_LIMITER: { limit } }, ctx: work.ctx });
  await work.finish();
  expect([res.status, await res.json()]).toEqual([429, { error: "rate_limited" }]);
  expect(limit).toHaveBeenCalledWith({ key: `task-request:${userId}` });
  expect(user).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  expect(work.waits).toHaveLength(0);
});

it("依頼が保存されたら設定済みの送信先でだけ宛名・タスク・期限を知らせ、Slack は本人を呼び出す", async () => {
  const { user, service, post } = mocks();
  await create();
  expect(user).toHaveBeenCalledOnce();
  expect(user.mock.calls[0]?.[0].pathname).toBe("/rest/v1/rpc/fm_group_request_task");
  expect(service.mock.calls.map(([url]) => url.pathname)).toEqual([claim, claim, claim]);
  const claims = service.mock.calls.map(([, init]) => z.string().parse(init.body));
  expect(claims.sort()).toEqual(provider.options.map(name => JSON.stringify({
    p_group_id: groupId, p_request_id: input.id, p_requested_by: userId, p_provider: name,
  })).sort());
  expect(post.mock.calls.map(([url]) => url.href).sort()).toEqual([
    "https://api.line.me/v2/bot/message/push", "https://discord.com/api/v10/channels/789/messages", "https://slack.com/api/chat.postMessage",
  ]);
  for (const [, init] of post.mock.calls) {
    const body = z.string().parse(init.body);
    for (const field of ["資料の確認", notice.recipient, "2026-12-28", web + "/t/" + groupId + "/tasks"]) {
      expect(body).toContain(field);
    }
    for (const field of [userId, input.id, input.user_id, taskId, cipher, "level", "token_cipher"]) expect(body).not.toContain(field);
  }
  const message = bodyOf(post, "chat.postMessage");
  expect(message).toMatchObject({ channel: "C1", blocks: [
    { type: "section", text: { type: "mrkdwn", text: "<@U2>" } },
    { type: "section", text: { type: "plain_text" } },
    { type: "actions", elements: [
      { type: "button", action_id: "task_accept", value: notice.action_id, text: { text: "引き受ける" } },
      { type: "button", action_id: "task_decline", value: notice.action_id, text: { text: "見送る" } },
    ] },
  ] });
  expect(bodyOf(post, "/messages")).toMatchObject({ allowed_mentions: { parse: [] } });
  expect(bodyOf(post, "/push")).toMatchObject({ to: chat });
  expect(new Headers(post.mock.calls.find(([url]) => url.hostname === "api.line.me")?.[1].headers)
    .get("X-Line-Retry-Key")).toBe(notice.action_id);
});

it("未連携でもメンバー表示で知らせ、題名でのメンションや実測値の送信を防ぐ", async () => {
  const { post } = mocks({ slack: [{ ...slack, title: "<!channel> 心拍数 120", due_at: null, slack_user_id: null }] });
  await create();
  expect(post).toHaveBeenCalledOnce();
  const body = z.string().parse(post.mock.calls[0]?.[1].body);
  expect(body).toContain("「タスク」");
  expect(body).toContain(notice.recipient);
  expect(body).toContain("task_accept");
  for (const field of ["<@", "!channel", "心拍", "120」", "期限"]) expect(body).not.toContain(field);
});

it("送信先なし・二重送信・失効済み・余計な個人情報を含む応答には送信しない", async () => {
  const { post, service } = mocks({
    discord: [], line: [{ ...line, disabled: true }], slack: [{ ...slack, level: "low" }],
  });
  await create();
  expect(service).toHaveBeenCalledTimes(3);
  expect(post).not.toHaveBeenCalled();
});

it("依頼の保存が拒否されたら、連携が有効でも通知を開始しない", async () => {
  const { post, service } = mocks(destinations, 409);
  const work = background();
  const res = await request("POST", path, input, { bindings, ctx: work.ctx });
  expect(res.status).toBe(409);
  expect(work.waits).toHaveLength(0);
  expect(service).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("同一依頼の再送で送信権を再取得できなければ、投稿は最初の1回だけ", async () => {
  const { post, service } = mocks({ discord: [notice] });
  const config = { LINE_CHANNEL_SECRET: undefined, SLACK_CLIENT_SECRET: undefined };
  await create(config);
  service.mockReturnValueOnce(Response.json([]));
  await create(config);
  expect(service).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0]?.[0].hostname).toBe("discord.com");
});

it("Slack 失効時にも他の送信先に届け、依頼と担当はそのままで該当の接続だけを無効化", async () => {
  const { user, post, service } = mocks();
  post.mockImplementation(url => url.hostname === "slack.com" ? Response.json({ ok: false, error: "token_revoked" })
    : new Response(null, { status: 200 }));
  await create();
  expect(post).toHaveBeenCalledTimes(3);
  expect(user).toHaveBeenCalledOnce();
  expect(service.mock.calls.filter(([url]) => url.pathname === disable)).toHaveLength(1);
  expect(bodyOf(service, disable)).toEqual({ p_group_id: groupId, p_provider: "slack", p_revision: 3 });
});

it("送信の成否が不明でも依頼を消さず、再投稿や接続解除をしない", async () => {
  const { user, post, service } = mocks({ slack: [slack] });
  post.mockReturnValueOnce(new Response(null, { status: 503 }));
  await create();
  expect(post).toHaveBeenCalledOnce();
  expect(user).toHaveBeenCalledOnce();
  expect(service.mock.calls.map(([url]) => url.pathname)).toEqual([claim, claim, claim]);
});
