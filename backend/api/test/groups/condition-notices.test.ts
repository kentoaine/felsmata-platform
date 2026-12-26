import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sendConditionNotices } from "../../src/groups/condition-notices";
import type { Env } from "../../src/env";
import app from "../../src/index";
import { encryptToken } from "../../src/connectors/slack";
import { bodyOf, chat, credentials, groupId, target } from "../connectors/connector-request";
import { env, userId } from "./group-request";
import { env as workerEnv } from "../calls/scheduling/ring-support";

const keyBytes = crypto.getRandomValues(new Uint8Array(32));
const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
const cipher = await encryptToken(key, groupId, { workspaceId: "T1", token: "fixture" });
const runtime: Env = { ...await workerEnv("NOTICE"), SUPABASE_URL: env.SUPABASE_URL, TIME_ZONE: env.TIME_ZONE,
  ...credentials, TYPESAFE_API_KEY: "choice-fixture", JEV_MODEL: "jev-1.13.0",
  SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "fixture", SLACK_TOKEN_KEY: btoa(String.fromCharCode(...keyBytes)),
  ELEVENLABS_AGENT_ID: "agent_1", ELEVENLABS_API_KEY: "fixture" };
const candidate = { group_id: groupId, user_id: userId };
const facts = { today: { level: "low" }, baseline: { level: "steady" } };
const decision = { targets: { discord: 3 }, facts, facts_revision: "b".repeat(64) };
const day = "2026-12-19";
const args = { p_group_id: groupId, p_user_id: userId, p_day: day };
const display_name = "A & B";
const text = "A & Bさんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。";
const token = { ...target, display_name };
const targets = {
  slack: { ...token, workspace_id: "T1", channel_id: "C1", token_cipher: cipher },
  discord: token, line: { ...token, workspace_id: chat, channel_id: chat },
};

function answer(allow = true, confidence = 1) {
  const top = (confidence + 1) / 2;
  return Response.json({ model: runtime.JEV_MODEL, answers: { notify: {
    type: "choice", choice: allow ? "allow" : "skip", confidence,
    probabilities: { allow: allow ? top : 1 - top, skip: allow ? 1 - top : top },
  } } });
}

function job() {
  const claimed = new Set<string>();
  const list = vi.fn(() => Response.json([candidate]));
  const begin = vi.fn((user: string) => {
    if (claimed.has(user)) return Response.json([]);
    claimed.add(user);
    return Response.json([decision]);
  });
  const prepare = vi.fn((name: keyof typeof targets) => Response.json([targets[name]]));
  const finish = vi.fn(() => new Response(null, { status: 204 }));
  const db = vi.fn((url: URL, init: RequestInit) => {
    const body = z.record(z.string(), z.unknown()).parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    switch (url.pathname.split("/").at(-1)) {
      case "fm_group_notice_candidates": return list();
      case "fm_group_notice_begin": return begin(z.uuid().parse(body.p_user_id));
      case "fm_group_notice_send_begin": return prepare(z.enum(["slack", "discord", "line"]).parse(body.p_provider));
      case "fm_group_notice_finish": return finish();
      case "fm_expire_action_reactions":
      case "fm_group_connector_disable": return new Response(null, { status: 204 });
      default: return new Response(null, { status: 403 });
    }
  });
  const jev = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(() => Promise.resolve(answer()));
  const post = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(() => Promise.resolve(Response.json({ ok: true })));
  const cleanup = vi.fn(() => Response.json({ conversations: [], has_more: false }));
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.origin === runtime.SUPABASE_URL) return Promise.resolve(db(url, init));
    if (url.href === "https://api.typesafe.ai/v1/systemone") return jev(url, init);
    if (url.hostname === "api.elevenlabs.io") return Promise.resolve(cleanup());
    return post(url, init);
  });
  const paths = () => db.mock.calls.map(([url]) => url.pathname.split("/").at(-1));
  return { db, list, begin, prepare, finish, jev, post, cleanup, paths };
}

const at = (time: string) => vi.setSystemTime(new Date(day + "T" + time + ":00+09:00"));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("08:00");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("8時から1日1回、Jev には同意した段階だけ、3つの連絡先には固定文だけを渡す", async () => {
  const { jev, post, db, begin, prepare, paths } = job();
  const axes = { today: { level: "low", sleep: "low", schedule: "mid" },
    baseline: { level: "good", sleep: "mid", schedule: "high" } };
  begin.mockImplementationOnce(user => {
    begin.mockImplementation(() => Response.json([]));
    return Response.json(user === userId ? [{ ...decision, facts: axes, targets: { slack: 3, discord: 3, line: 3 } }] : []);
  });
  expect((await sendConditionNotices(runtime)).sent).toBe(3);
  expect((await sendConditionNotices(runtime)).sent).toBe(0);
  expect(jev).toHaveBeenCalledOnce();
  expect(bodyOf(jev, "/systemone").state).toEqual(axes);
  const sent = JSON.stringify(bodyOf(jev, "/systemone"));
  for (const field of [groupId, userId, day, display_name, "score", "recovery", "workspace", "channel", "slack", "meeting"]) {
    expect(sent).not.toContain(field);
  }
  expect(bodyOf(db, "_candidates")).toEqual({ p_day: day });
  expect(bodyOf(db, "_notice_begin")).toEqual(args);
  expect(bodyOf(db, "_send_begin")).toEqual({ ...args, p_provider: "slack", p_revision: 3, p_facts_revision: decision.facts_revision });
  expect(prepare.mock.calls).toEqual([["slack"], ["discord"], ["line"]]);
  expect(db.mock.calls.every(([, init]) => new Headers(init.headers).get("apikey") === credentials.SUPABASE_SERVICE_ROLE_KEY)).toBe(true);
  expect(paths().filter(path => path === "fm_group_notice_finish")).toHaveLength(3);
  expect(JSON.stringify(db.mock.calls)).not.toContain(text);
  expect(post.mock.calls.map(([url]) => url.href)).toEqual([
    "https://slack.com/api/chat.postMessage", "https://discord.com/api/v10/channels/789/messages",
    "https://api.line.me/v2/bot/message/push",
  ]);
  expect(bodyOf(post, "/chat.postMessage")).toEqual({
    channel: "C1", text: text.replace("&","&amp;"), mrkdwn: false, unfurl_links: false, unfurl_media: false,
  });
  expect(bodyOf(post, "/messages")).toEqual({ content: text, allowed_mentions: { parse: [] } });
  expect(bodyOf(post, "/push")).toEqual({ to: chat, messages: [{ type: "text", text }] });
  expect(z.uuid().safeParse(new Headers(post.mock.calls[2]?.[1].headers).get("X-Line-Retry-Key")).success).toBe(true);
});

it.each(["00:00", "07:59", "21:00", "23:59"])("静かな時間 %s には候補も読まない", async time => {
  at(time);
  const { db, jev, post } = job();
  await sendConditionNotices(runtime);
  expect(db).not.toHaveBeenCalled();
  expect(jev).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("TIME_ZONE の日付と20時59分を使い、総合だけの共有には軸を渡さない", async () => {
  vi.setSystemTime(new Date("2026-12-18T20:59:00Z"));
  const { db, jev, post } = job();
  await sendConditionNotices({ ...runtime, TIME_ZONE: "UTC" });
  expect(bodyOf(db,"_candidates")).toEqual({ p_day: "2026-12-18" });
  expect(bodyOf(jev,"/systemone").state).toEqual(facts);
  expect(post).toHaveBeenCalledOnce();
});

it.each(["判定前","判定後","送信直前","翌日"])("%s に時間帯か対象日が変われば送らない", async timing => {
  const { begin, jev, prepare, post, db } = job();
  if (timing === "判定前") begin.mockImplementation(() => { at("21:00"); return Response.json([decision]); });
  if (timing === "判定後") jev.mockImplementation(() => { at("21:00"); return Promise.resolve(answer()); });
  if (timing === "送信直前" || timing === "翌日") prepare.mockImplementation(() => {
    if (timing === "翌日") vi.setSystemTime(new Date("2026-12-20T08:00:00+09:00"));
    else at("21:00");
    return Response.json([token]);
  });
  await sendConditionNotices(runtime);
  expect(jev).toHaveBeenCalledTimes(timing === "判定前" ? 0 : 1);
  expect(post).not.toHaveBeenCalled();
  expect(bodyOf(db, "_finish").p_result).toBe("skipped");
});

it.each(["不許可", "低確信", "時間切れ", "通信失敗", "形式不正", "429", "500"])("Jev の%sで通知を終え、自動でやり直さない", async reason => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { db, jev, post, prepare } = job();
  if (reason === "時間切れ") {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 2500 ? timeout.signal : new AbortController().signal);
    jev.mockImplementationOnce(() => {
      timeout.abort();
      return Promise.resolve(answer());
    });
  } else if (reason === "通信失敗") jev.mockRejectedValue(new Error("private upstream detail"));
  else if (reason === "不許可") jev.mockResolvedValue(answer(false));
  else if (reason === "低確信") jev.mockResolvedValue(answer(true, 0.7));
  else if (reason === "形式不正") jev.mockResolvedValue(Response.json({ choice: "allow" }));
  else jev.mockResolvedValue(new Response("private upstream detail", { status: Number(reason) }));
  await sendConditionNotices(runtime);
  await sendConditionNotices(runtime);
  expect(jev).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(bodyOf(db, "_finish")).toEqual({ ...args, p_provider: null, p_result: "skipped" });
  for (const call of log.mock.calls) expect(call).toEqual(["TypeSafe","systemone",expect.any(Number)]);
});

it.each([[], [{ ...decision, facts: { today: { level: "steady" }, baseline: facts.baseline } }],
  [{ ...decision, facts: { today: { level: "low", score: 10 }, baseline: facts.baseline } }],
  [{ ...decision, facts: { today: { level: "low", sleep: "mid" }, baseline: facts.baseline } }],
  [{ ...decision, facts: { today: facts.today } }]].map(rows => ({ rows })))("対象外や不正な材料で判定しない", async ({ rows }) => {
  const { begin, jev, post } = job();
  begin.mockReturnValue(Response.json(rows));
  await sendConditionNotices(runtime);
  expect(jev).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it.each([null, { ...token, revision: 4 }, { ...token, disabled: true }, { ...token, channel_id: null }])(
  "再照合で対象から外れたら投稿しない", async row => {
    const { prepare, post, db } = job();
    prepare.mockReturnValue(Response.json(row ? [row] : []));
    await sendConditionNotices(runtime);
    expect(prepare).toHaveBeenCalledOnce();
    expect(post).not.toHaveBeenCalled();
    expect(bodyOf(db, "_finish").p_result).toBe("skipped");
  });

it.each([[401,"failed"],[400,"failed"],[429,"rate_limited"],[503,"unknown"],[0,"unknown"]] as const)(
  "投稿の失敗 %i は %s を記録し、同じ日に再送しない", async (status, result) => {
    const { post, db, paths } = job();
    if (status === 0) post.mockRejectedValue(new Error("unreachable"));
    else post.mockResolvedValue(new Response(null, { status }));
    await sendConditionNotices(runtime);
    await sendConditionNotices(runtime);
    expect(post).toHaveBeenCalledOnce();
    expect(bodyOf(db,"_finish")).toEqual({ ...args, p_provider: "discord", p_result: result });
    expect(paths().includes("fm_group_connector_disable")).toBe(status === 401);
    if (status === 401) expect(bodyOf(db, "_disable")).toEqual({ p_group_id: groupId, p_provider: "discord", p_revision: 3 });
  });

it("1回に4組まで。1件の不正データ・接続エラー・結果保存の失敗で別の送信を止めない", async () => {
  const { list, begin, post, finish } = job();
  list.mockReturnValue(Response.json([{}, ...Array.from({ length: 5 }, () => ({ ...candidate, user_id: crypto.randomUUID() }))]));
  begin.mockImplementationOnce(() => Response.json([{ ...decision, targets: { discord: 3, line: 3 } }]));
  post.mockRejectedValueOnce(new Error("timeout"));
  finish.mockImplementationOnce(() => { throw new Error("unavailable"); });
  const result = await sendConditionNotices(runtime);
  expect(begin).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenCalledTimes(4);
  expect(result.sent).toBe(3);
  expect(result.failed).toBe(2);
});

async function schedule(bindings: Env) {
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => { waits.push(promise); } } as ExecutionContext;
  app.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now(), noRetry: () => undefined }, bindings, ctx);
  await Promise.all(waits);
}

it("定期実行の入口から通知と通話記録の削除を独立に始める", async () => {
  const { post, cleanup, list } = job();
  await schedule(runtime);
  expect(post).toHaveBeenCalledOnce();
  list.mockImplementationOnce(() => { throw new Error("unavailable"); });
  await schedule(runtime);
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledOnce();
});

it.each(["SUPABASE_SERVICE_ROLE_KEY","TYPESAFE_API_KEY"])("%s なしでも定期の通話記録の削除は動く", async missing => {
  const { db, jev, post, cleanup } = job();
  await schedule({ ...runtime, [missing]: undefined });
  expect(db.mock.calls.map(([url]) => url.pathname.split("/").at(-1)))
    .toEqual(missing === "SUPABASE_SERVICE_ROLE_KEY" ? [] : ["fm_expire_action_reactions"]);
  expect(jev).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledOnce();
});

it("確認した投稿先の鍵がなければ、他の接続が使えても Jev に段階を送らない", async () => {
  const { db, jev, prepare, post } = job();
  await sendConditionNotices({ ...runtime, DISCORD_BOT_TOKEN: undefined });
  expect(jev).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  expect(bodyOf(db, "_finish")).toEqual({ ...args, p_provider: null, p_result: "skipped" });
});

it("鍵が欠けた接続だけを見送り、他の確認済みの投稿先には送れる", async () => {
  const { begin, jev, prepare, post } = job();
  begin.mockReturnValueOnce(Response.json([{ ...decision, targets: { discord: 3, line: 3 } }]));
  const result = await sendConditionNotices({ ...runtime, DISCORD_BOT_TOKEN: undefined });
  expect(jev).toHaveBeenCalledOnce();
  expect(prepare.mock.calls).toEqual([["line"]]);
  expect(post).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ sent: 1, skipped: 1 });
});
