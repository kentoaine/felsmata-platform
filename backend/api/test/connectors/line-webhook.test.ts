import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { app } from "../../src/index";
import { bodyOf, chat, credentials, expiration, line, mockConnector, send } from "./connector-request";
import { env } from "../groups/group-request";

const room = "R" + "b".repeat(32);
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function signature(raw: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(credentials.LINE_CHANNEL_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(raw)))));
}

async function webhook(raw: string, signed = raw, extra: object = {}) {
  return app.request("/line/webhook", {
    method: "POST", body: raw, headers: { "Content-Type": "application/json", "X-Line-Signature": await signature(signed) },
  }, { ...env, ...credentials, ...extra });
}
const source = { type: "group", groupId: chat };
const lineEvent = (text: string) => ({
  type: "message", timestamp: Date.now(), source, message: { type: "text", text }, replyToken: "reply-fixture",
});

it("LINE の検証は JWT なしで生の本文を照合し、改ざん・署名なし・鍵不足を区別する", async () => {
  const { db, service, provider } = mockConnector();
  const raw = '{ "events" : [ ] }\n';
  expect((await webhook(raw)).status).toBe(200);
  const bad = await webhook(raw, '{"events":[]}');
  expect([bad.status, await bad.json()]).toEqual([401, { error: "line_invalid_signature" }]);
  for (const value of ["", "not-base64", "A".repeat(44)]) {
    expect((await app.request("/line/webhook", {
      method: "POST", body: raw, headers: { "x-line-signature": value },
    }, { ...env, ...credentials })).status).toBe(401);
  }
  expect((await webhook("{")).status).toBe(400);
  expect((await webhook("{", raw)).status).toBe(401);
  for (const key of ["LINE_CHANNEL_SECRET", "LINE_CHANNEL_ACCESS_TOKEN", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const missing = await webhook(raw, raw, { [key]: undefined });
    expect([missing.status, await missing.json()]).toEqual([503, { error: "line_not_configured" }]);
  }
  expect(db).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("LINE の合言葉はハッシュだけで照合し、グループ名を確かめた後に接続と返信を行う", async () => {
  const { db, service, provider } = mockConnector({}, Response.json({ groupId: chat, groupName: "group" }), Response.json({}));
  const install = await send("POST", line + "/install");
  expect(install.headers.get("cache-control")).toBe("no-store");
  const pair = z.object({ phrase: z.string(), friend_url: z.string(), expires_at: z.string() }).parse(await install.json());
  expect(pair.phrase).toMatch(/^BT(-[A-Z2-9]{4}){3}$/u);
  expect(pair.friend_url).toBe("https://line.me/R/ti/p/%40example");
  expect(pair.expires_at).toBe(expiration);
  const { p_state_hash: hash } = bodyOf(db, "_begin");
  expect(hash).toMatch(/^[0-9a-f]{64}$/u);
  const event = lineEvent(pair.phrase);
  const res = await webhook(JSON.stringify({ events: [event] }, null, 2));
  expect(res.status).toBe(200);
  expect(bodyOf(service, "_complete")).toEqual({
    p_provider: "line", p_user_id: null, p_state_hash: hash, p_workspace_id: chat, p_workspace_name: "group",
    p_bot_user_id: null, p_token_cipher: null, p_event_at: new Date(event.timestamp).toISOString(),
  });
  expect(JSON.stringify([db.mock.calls, service.mock.calls, provider.mock.calls])).not.toContain(pair.phrase);
  expect(provider.mock.calls.map(([url, init]) => [url.pathname, init.method])).toEqual([
    [`/v2/bot/group/${chat}/summary`, "GET"], ["/v2/bot/message/reply", "POST"],
  ]);
  expect(bodyOf(provider, "/reply")).toEqual({ replyToken: event.replyToken, messages: [{ type: "text", text: "ブッチングとつながりました" }] });
  expect(new Headers(provider.mock.calls[1]?.[1].headers).has("X-Line-Retry-Key")).toBe(false);
});

it("合言葉以外・個人トーク・部分一致・テキスト以外を読み捨て、本文をログや応答に残さない", async () => {
  const { db, provider, service } = mockConnector();
  const log = vi.spyOn(console, "error");
  const warn = vi.spyOn(console, "warn");
  const code = "BT-ABCD-EFGH-JKLM";
  const res = await webhook(JSON.stringify({ events: [lineEvent("fixture-text"), lineEvent("x" + code),
    { ...lineEvent(code), source: { type: "user" } }, { ...lineEvent(code), message: { type: "image" } },
    { type: "memberLeft", source, timestamp: Date.now() }] }));
  expect([res.status, await res.text()]).toEqual([200, ""]);
  for (const sink of [log, warn, db, provider, service]) expect(sink).not.toHaveBeenCalled();
});

it("LINE 複数人トークでは roomId に接続し、使用済みの合言葉に再返信しない", async () => {
  const events = [{ ...lineEvent("BT-ABCD-EFGH-JKLM"), source: { type: "room", roomId: room } }];
  const { service, provider } = mockConnector({}, Response.json({}));
  expect((await webhook(JSON.stringify({ events }))).status).toBe(200);
  expect(bodyOf(service, "_complete")).toMatchObject({ p_workspace_id: room, p_workspace_name: "複数人トーク" });
  expect(provider).toHaveBeenCalledOnce();
  expect(provider.mock.calls[0]?.[0].pathname).toBe("/v2/bot/message/reply");
  const repeated = mockConnector({ complete: null });
  expect((await webhook(JSON.stringify({ events }))).status).toBe(200);
  expect(repeated.provider).not.toHaveBeenCalled();
});

it("LINE の退出は署名を通ったトーク ID と発生時刻だけを DB に渡す", async () => {
  const { service, provider } = mockConnector();
  const timestamp = Date.now();
  const raw = JSON.stringify({ events: [{ type: "leave", timestamp, source }] });
  expect((await webhook(raw, "different")).status).toBe(401);
  expect(service).not.toHaveBeenCalled();
  expect((await webhook(raw)).status).toBe(200);
  expect(bodyOf(service, "_line_leave")).toEqual({ p_workspace_id: chat, p_event_at: new Date(timestamp).toISOString() });
  expect(service).toHaveBeenCalledOnce();
  expect(provider).not.toHaveBeenCalled();
});

it("LINE のグループ名が照合できなくても、同じ配信の退出通知は処理する", async () => {
  const { service, provider } = mockConnector({}, Response.json({ groupId: "C" + "b".repeat(32), groupName: "other" }));
  const timestamp = Date.now();
  const res = await webhook(JSON.stringify({ events: [
    lineEvent("BT-ABCD-EFGH-JKLM"), { type: "leave", timestamp, source: { type: "room", roomId: room } },
  ] }));
  expect([res.status, await res.json()]).toEqual([502, { error: "line_request_failed" }]);
  expect(bodyOf(service, "_line_leave")).toEqual({ p_workspace_id: room, p_event_at: new Date(timestamp).toISOString() });
  expect(service).toHaveBeenCalledOnce();
  expect(provider).toHaveBeenCalledOnce();
});
