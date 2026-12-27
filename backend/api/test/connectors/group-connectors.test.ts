import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { memberMessage } from "../../src/connectors/connector";
import { sha256Hex } from "../../src/hash";
import { bodyOf, chat, credentials, discord, groupId, guild, line, list, mockConnector, send, sending, target } from "./connector-request";
import { userId, web } from "../groups/group-request";

const state = "c".repeat(64);
const message = (text = "x") => ({ sendId: crypto.randomUUID(), text, revision: 3 });
const lineTarget = { ...target, workspace_id: chat, channel_id: chat };
const callback = "/v1/groups/connectors/discord/complete";
const oauth = { code: "grant", state };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("一覧は公開列に絞り、鍵の無いサービスも個別の状態を返す", async () => {
  const visible = { provider: "discord", status: "active", workspace_name: "Server", channel_name: "text", revision: 3 };
  const { service, db } = mockConnector({ fm_group_connector_connections: [{ ...target, ...visible }] });
  const res = await send("GET", list);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ owner: true, connectors: [
    { provider: "slack", connected: false, status: "not_configured" }, { ...visible, connected: true },
    { provider: "line", connected: false, status: "disconnected" },
  ] });
  expect(db.mock.calls[1]?.[0].searchParams.get("group_id")).toBe("eq." + groupId);
  expect(db).toHaveBeenCalledTimes(2);
  expect(service).not.toHaveBeenCalled();
});

it.each(["  サンプル  ", ""])("送信時の一覧には本人の表示名を含めず、本文の上限だけを加える", async display_name => {
  const { db, provider } = mockConnector({ "rpc/fm_group_role": "member", fm_profiles: [{ display_name }] });
  const response = await send("GET", list + "?include=message_limits");
  const prefix = memberMessage(display_name, "").length;
  expect(await response.json()).toEqual({ owner: false, connectors: [
    { provider: "slack", connected: false, status: "not_configured" },
    { provider: "discord", connected: false, status: "disconnected" },
    { provider: "line", connected: false, status: "disconnected" },
  ],
    message_limits: { slack: 2000, discord: 2000 - prefix, line: 5000 - prefix } });
  expect(db.mock.calls.at(-1)?.[0].search).toBe(`?user_id=eq.${userId}&select=display_name`);
  expect(provider).not.toHaveBeenCalled();
});

it("チーム外の人が接続先を読んだり本人の送信を始めたりできない", async () => {
  const { db, service, provider } = mockConnector({ "rpc/fm_group_role": null });
  for (const path of [list, list + "?include=message_limits", discord, line]) expect((await send("GET", path)).status).toBe(403);
  expect(db.mock.calls.every(([url]) => url.pathname.endsWith("/fm_group_role"))).toBe(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  db.mockImplementation(url => url.pathname.endsWith("_send_begin") ? new Response(null, { status: 403 }) : Response.json([]));
  for (const path of [discord, line]) expect((await send("POST", path + "/messages", message())).status).toBe(403);
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("未対応のサービスと旧 Slack API を公開しない", async () => {
  const { db, service, provider } = mockConnector();
  for (const path of [list + "/unsupported", `/v1/groups/${groupId}/slack`]) {
    expect((await send("POST", path + "/install")).status).toBe(404);
  }
  expect(db).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it.each(["DISCORD_BOT_TOKEN", "DISCORD_CLIENT_SECRET", "DISCORD_CLIENT_ID", "LINE_CHANNEL_SECRET",
  "LINE_CHANNEL_ACCESS_TOKEN", "LINE_BOT_BASIC_ID"])("%s が無ければ該当サービスだけ未設定", async key => {
  const { db, service, provider } = mockConnector();
  const name = key.startsWith("LINE") ? "line" : "discord";
  const res = await send("POST", list + "/" + name + "/install", undefined, { [key]: undefined });
  expect([res.status, await res.json()]).toEqual([503, { error: name + "_not_configured" }]);
  expect(db).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
  expect((await send("POST", (name === "line" ? discord : line) + "/install", undefined, { [key]: undefined })).status).toBe(200);
});

it.each([discord, line])("%s は owner だけが管理できる", async path => {
  const { service, provider, db } = mockConnector({ "rpc/fm_group_role": "member" });
  for (const [method, suffix, args] of [["GET", "/channels"], ["PUT", "/channel", { channel_id: "789", revision: 3 }],
    ["DELETE", ""]] as const) {
    expect((await send(method, path + suffix, args)).status).toBe(403);
  }
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  db.mockImplementation(() => Response.json({}, { status: 403 }));
  expect((await send("POST", path + "/install")).status).toBe(403);
  expect(service).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});

it("Discord は bot と権限 3072 だけを要求し、JWT と provider に state を結び付ける", async () => {
  const { db } = mockConnector();
  const res = await send("POST", discord + "/install");
  const url = new URL(z.object({ url: z.url() }).parse(await res.json()).url);
  const nonce = url.searchParams.get("state") ?? "";
  expect(nonce).toMatch(/^[0-9a-f]{64}$/u);
  expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: credentials.DISCORD_CLIENT_ID, scope: "bot", permissions: "3072", response_type: "code", state: nonce,
    redirect_uri: web + "/connectors/discord/callback",
  });
  expect(bodyOf(db, "_begin")).toEqual({ p_group_id: groupId, p_provider: "discord", p_state_hash: await sha256Hex(nonce) });
});

it("Discord のコード交換で受けた guild だけを保存し、URL の guild_id は使わない", async () => {
  const { db, provider, service } = mockConnector({}, Response.json({ guild, access_token: "discard" }));
  const res = await send("POST", callback + "?guild_id=999", oauth);
  expect(await res.json()).toEqual({ group_id: groupId });
  expect(bodyOf(db, "_state_group")).toEqual({ p_provider: "discord", p_state_hash: await sha256Hex(state) });
  const [url, init] = provider.mock.calls[0] ?? [];
  expect(url?.href).toBe("https://discord.com/api/oauth2/token");
  expect(init?.method).toBe("POST");
  expect(new Headers(init?.headers).get("Authorization")).toBe("Basic " + btoa("client:client-fixture"));
  expect(init?.body instanceof URLSearchParams && Object.fromEntries(init.body)).toEqual({
    grant_type: "authorization_code", code: "grant", redirect_uri: web + "/connectors/discord/callback",
  });
  expect(bodyOf(service, "_complete")).toEqual({ p_provider: "discord", p_user_id: userId, p_state_hash: await sha256Hex(state),
    p_workspace_id: guild.id, p_workspace_name: guild.name, p_bot_user_id: null, p_token_cipher: null, p_event_at: null });
});

it("Discord の state が無効なら code を外に出さない", async () => {
  const { db, provider, service } = mockConnector();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  db.mockImplementation(() => new Response(null, { status: 403 }));
  expect((await send("POST", callback, oauth)).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  expect(service).not.toHaveBeenCalled();
});

it.each([{}, { guild: { id: "1" } }, { guild: { id: "../", name: "x" } }])("guild の照合に失敗したら保存しない", async grant => {
  const { service } = mockConnector({}, Response.json(grant));
  const res = await send("POST", callback + "?guild_id=999", oauth);
  expect([res.status, await res.json()]).toEqual([502, { error: "discord_guild_missing" }]);
  expect(service).not.toHaveBeenCalled();
});

it("Discord の同一サーバーのテキストチャンネルだけを選べ、保存時にも一覧と revision を確かめる", async () => {
  const rows = [{ id: "789", type: 0, name: "text", guild_id: guild.id }, { id: "1", type: 2, name: "voice" },
    { id: "2", type: 0, name: "other", guild_id: "123" }, { id: "3", type: 4, name: "category" }];
  const { provider, service } = mockConnector({}, ...[rows, rows, rows].map(data => Response.json(data)));
  expect(await (await send("GET", discord + "/channels")).json()).toEqual({
    revision: 3, selected_id: "789", channels: [{ id: "789", name: "text" }],
  });
  expect((await send("PUT", discord + "/channel", { channel_id: "789", revision: 1 })).status).toBe(409);
  expect((await send("PUT", discord + "/channel", { channel_id: "2", revision: 3 })).status).toBe(400);
  expect((await send("PUT", discord + "/channel", { channel_id: "789", revision: 3 })).status).toBe(204);
  expect(provider).toHaveBeenCalledTimes(3);
  for (const [url, init] of provider.mock.calls) {
    expect(url.pathname).toBe("/api/v10/guilds/123456/channels");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bot " + credentials.DISCORD_BOT_TOKEN);
  }
  expect(bodyOf(service, "_set_channel")).toEqual({ p_user_id: userId, p_provider: "discord", p_group_id: groupId,
    p_revision: 3, p_channel_id: "789", p_channel_name: "text" });
});

it.each([["discord", 2000], ["line", 5000]] as const)("%s は表示名を含めて上限を守り、本文を DB に渡さない", async (name, max) => {
  const text = "@everyone " + "字".repeat(max - memberMessage("", "@everyone ").length);
  const path = list + "/" + name + "/messages";
  const input = message(text);
  const { provider, db, service } = mockConnector({ target: [name === "line" ? lineTarget : target] }, Response.json({}));
  expect((await send("POST", path, message(text + "a"))).status).toBe(400);
  expect((await send("POST", path, input)).status).toBe(204);
  expect(provider).toHaveBeenCalledOnce();
  const [url, init] = provider.mock.calls[0] ?? [];
  const headers = new Headers(init?.headers);
  expect(init?.method).toBe("POST");
  if (name === "discord") {
    expect(url?.pathname).toBe("/api/v10/channels/789/messages");
    expect(headers.get("Authorization")).toBe("Bot " + credentials.DISCORD_BOT_TOKEN);
    expect(bodyOf(provider, "/messages")).toEqual({ content: memberMessage("", text), allowed_mentions: { parse: [] } });
  } else {
    expect(url?.pathname).toBe("/v2/bot/message/push");
    expect(headers.get("X-Line-Retry-Key")).toBe(input.sendId);
    expect(headers.get("Authorization")).toBe("Bearer " + credentials.LINE_CHANNEL_ACCESS_TOKEN);
    expect(bodyOf(provider, "/push")).toEqual({ to: chat, messages: [{ type: "text", text: memberMessage("", text) }] });
  }
  expect(bodyOf(db, "_send_begin")).toEqual({ p_group_id: groupId, p_provider: name, p_revision: 3, p_send_id: input.sendId });
  expect(bodyOf(db, "_finish")).toEqual({ p_provider: name, p_send_id: input.sendId, p_result: "sent" });
  expect(JSON.stringify([db.mock.calls, service.mock.calls])).not.toContain(text);
});

it.each(["discord", "line"])("%s は二重送信、失効、照合後の変更、回数超過で投稿しない", async name => {
  const path = list + "/" + name + "/messages";
  for (const [result, disabled, revision, status] of [["sent", false, 3, 204], ["sending", false, 3, 409],
    ["send", true, 3, 409], ["send", false, 4, 409], ["rejected_changed", false, 3, 409]] as const) {
    const { provider } = mockConnector({ "rpc/fm_group_connector_send_begin": [{ ...sending, result }],
      target: [{ ...target, disabled, revision }] });
    expect((await send("POST", path, message())).status).toBe(status);
    expect(provider).not.toHaveBeenCalled();
  }
  const { db } = mockConnector();
  expect((await send("POST", path, message(), { GROUP_LIMITER: { limit: () => Promise.resolve({ success: false }) } })).status).toBe(429);
  expect(db).not.toHaveBeenCalled();
});

it.each([[401, 0], [403, 50001], [403, 50013], [404, 10003], [404, 10004]])(
  "Discord %i / %i の失効はその revision だけ無効にする", async (status, code) => {
    const { service, db } = mockConnector({}, Response.json({ code }, { status }));
    const res = await send("POST", discord + "/messages", message());
    expect([res.status, await res.json()]).toEqual([409, { error: "discord_reconnect_required" }]);
    expect(bodyOf(service, "_disable")).toEqual({ p_provider: "discord", p_group_id: groupId, p_revision: 3 });
    expect(bodyOf(db, "_finish").p_result).toBe("failed");
  });

it("Discord の 429 は秒数を切り上げて返し、再送しない", async () => {
  const { provider } = mockConnector({}, Response.json({ retry_after: 2.2 }, { status: 429 }));
  const res = await send("POST", discord + "/messages", message());
  expect([res.status, res.headers.get("Retry-After"), await res.json()]).toEqual([
    429, "3", { error: "discord_rate_limited", retry_after: 3 },
  ]);
  expect(provider).toHaveBeenCalledOnce();
});

it.each([true, false])("Discord の最後の接続のときだけ Bot が退出する last=%s", async last => {
  const { db, provider } = mockConnector({ "rpc/fm_group_connector_disconnect": last }, new Response(null, { status: 204 }));
  expect((await send("DELETE", discord)).status).toBe(204);
  expect(bodyOf(db, "_disconnect")).toEqual({ p_group_id: groupId, p_provider: "discord", p_revision: 3 });
  expect(provider).toHaveBeenCalledTimes(last ? 1 : 0);
  if (last) {
    expect(provider.mock.calls[0]?.[0].pathname).toBe("/api/v10/users/@me/guilds/123456");
    expect(provider.mock.calls[0]?.[1].method).toBe("DELETE");
  }
});

it.each([discord, line])("古い画面から %s の新しい接続を解除しない", async path => {
  const { db, provider } = mockConnector({ target: [path === line ? lineTarget : target] });
  expect((await send("DELETE", path + "?revision=0")).status).toBe(400);
  expect((await send("DELETE", path + "?revision=2")).status).toBe(409);
  expect(db.mock.calls.some(([url]) => url.pathname.endsWith("_disconnect"))).toBe(false);
  expect(provider).not.toHaveBeenCalled();
});

it("Discord の退出が制限されたら、解除後でも待ち秒数を返して再試行しない", async () => {
  const { db, provider } = mockConnector({}, Response.json({ retry_after: 4.5 }, { status: 429 }));
  const res = await send("DELETE", discord + "?revision=3");
  expect(bodyOf(db, "_disconnect").p_revision).toBe(3);
  expect([res.status, res.headers.get("Retry-After"), await res.json()]).toEqual([
    429, "5", { error: "discord_rate_limited", retry_after: 5 },
  ]);
  expect(provider).toHaveBeenCalledOnce();
});

it.each([[404, 10004, 204], [403, 50013, 502]])("Discord 退出時に既に退出した場合と失敗を区別する %i", async (status, code, result) => {
  const { provider } = mockConnector({}, Response.json({ code }, { status }));
  const res = await send("DELETE", discord + "?revision=3");
  expect(res.status).toBe(result);
  if (result === 502) expect(await res.json()).toEqual({ error: "discord_leave_failed" });
  expect(provider).toHaveBeenCalledOnce();
});

it("LINE は合言葉だけで投稿先を変え、解除しても共通 Bot を退室させない", async () => {
  const { db, provider } = mockConnector({ target: [lineTarget] });
  expect((await send("GET", line + "/channels")).status).toBe(400);
  expect((await send("PUT", line + "/channel", { channel_id: chat, revision: 3 })).status).toBe(400);
  expect((await send("POST", "/v1/groups/connectors/line/complete", oauth)).status).toBe(400);
  expect((await send("DELETE", line)).status).toBe(204);
  expect(bodyOf(db, "_disconnect")).toEqual({ p_group_id: groupId, p_provider: "line", p_revision: 3 });
  expect(provider).not.toHaveBeenCalled();
});

it.each([["You have reached your monthly limit.", "line_monthly_limit"], ["Too many requests", "line_rate_limited"]])(
  "LINE の 429 は %s を区別する", async (detail, code) => {
    const { db, provider } = mockConnector({ target: [lineTarget] }, Response.json({ message: detail }, { status: 429 }));
    const res = await send("POST", line + "/messages", message());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: code });
    expect(provider).toHaveBeenCalledOnce();
    expect(bodyOf(db, "_finish").p_result).toBe("failed");
  });

it("LINE が同じ Retry-Key を受け付け済みなら sent にする", async () => {
  const { db, provider } = mockConnector({ target: [lineTarget] }, Response.json({}, {
    status: 409, headers: { "x-line-accepted-request-id": "fixture" },
  }));
  expect((await send("POST", line + "/messages", message())).status).toBe(204);
  expect(provider).toHaveBeenCalledOnce();
  expect(bodyOf(db, "_finish").p_result).toBe("sent");
});

it.each([401, 403, 404])("LINE の push で %i が返ったら使った接続だけを無効にする", async status => {
  const { db, service } = mockConnector({ target: [lineTarget] }, new Response(null, { status }));
  const res = await send("POST", line + "/messages", message());
  expect([res.status, await res.json()]).toEqual([409, { error: "line_reconnect_required" }]);
  expect(bodyOf(service, "_disable")).toEqual({ p_provider: "line", p_group_id: groupId, p_revision: 3 });
  expect(bodyOf(db, "_finish").p_result).toBe("failed");
});

it.each(["discord", "line"])("%s の送信結果が不明なら再送せず、本文・鍵・外部の応答を漏らさない", async name => {
  const log = vi.spyOn(console, "error");
  const warn = vi.spyOn(console, "warn");
  const { provider, db } = mockConnector({ target: [name === "line" ? lineTarget : target] }, Response.json({ error: "fixture-detail" }, { status: 500 }));
  const res = await send("POST", list + "/" + name + "/messages", message("fixture-text"));
  expect([res.status, await res.json()]).toEqual([502, { error: name + "_delivery_unknown" }]);
  expect(provider).toHaveBeenCalledOnce();
  expect(bodyOf(db, "_finish").p_result).toBe("unknown");
  expect(log).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
});

it.each(["discord", "line"])("%s が転送を返したら追わず、送信結果は不明として再送しない", async name => {
  const { provider, db } = mockConnector({ target: [name === "line" ? lineTarget : target] },
    new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/" } }));
  const res = await send("POST", list + "/" + name + "/messages", message());
  expect([res.status, await res.json()]).toEqual([502, { error: name + "_delivery_unknown" }]);
  expect(provider).toHaveBeenCalledOnce();
  expect(bodyOf(db, "_finish").p_result).toBe("unknown");
});

const meetingId = crypto.randomUUID();
const meeting = {
  title: "進行の相談", start_at: "2026-12-29T14:30:00Z", end_at: "2026-12-29T15:30:00Z", action_id: crypto.randomUUID(),
};

it.each(["discord", "line"])("%s の無理ぽでは本人の会議を照合し、題名・日時を含めてから送信結果を記録する", async name => {
  const input = { ...message("今回は欠席します。"), meetingId, kind: "decline" };
  const { db, provider } = mockConnector({
    "rpc/fm_group_connector_send_begin": [{ ...sending, meeting }], target: [name === "line" ? lineTarget : target],
  }, Response.json({}));
  const response = await send("POST", list + "/" + name + "/messages", input);
  expect(response.status).toBe(204);
  expect(bodyOf(db, "_send_begin")).toEqual({
    p_group_id: groupId, p_provider: name, p_send_id: input.sendId, p_revision: 3, p_meeting_id: meetingId, p_kind: "decline",
  });
  const posted = JSON.stringify(bodyOf(provider, name === "line" ? "/push" : "/messages"));
  for (const value of ["進行の相談", "2026-12-29 23:30", "2026-12-30 00:30", "今回は欠席します。"]) expect(posted).toContain(value);
  for (const value of [meetingId, userId, groupId, meeting.action_id]) expect(posted).not.toContain(value);
  expect(bodyOf(db, "_finish")).toEqual({ p_provider: name, p_send_id: input.sendId, p_result: "sent" });
});

it("サーバーの会議情報がない場合や参照を加えると文字数を超える場合は投稿せず、登録した操作を失敗で終える", async () => {
  for (const [reference, status] of [[null, 502], [meeting, 400]] as const) {
    const { db, provider } = mockConnector({ "rpc/fm_group_connector_send_begin": [{ ...sending, meeting: reference }] });
    const input = { ...message("文".repeat(1960)), meetingId, kind: "reschedule" };
    expect((await send("POST", discord + "/messages", input)).status).toBe(status);
    expect(provider).not.toHaveBeenCalled();
    expect(bodyOf(db, "_finish")).toMatchObject({ p_result: "failed" });
  }
});

it("会議と連絡種別は両方を必須にし、代理回答やチーム外からの題名の注入を拒む", async () => {
  const { db, provider } = mockConnector();
  for (const fields of [{ meetingId }, { kind: "async" }, { meetingId, kind: "attending" },
    { meetingId, kind: "decline", userId }, { meetingId, kind: "async", title: "題名" }]) {
    expect((await send("POST", discord + "/messages", { ...message(), ...fields })).status).toBe(400);
  }
  expect(db).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});
