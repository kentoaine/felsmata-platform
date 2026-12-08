import { Hono } from "hono";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import type { Env } from "../src/env";
import { HttpError } from "../src/http";
import { callItemRow, callRow } from "../src/models";
import { calls } from "../src/routes/calls";

const callId = "c5568d62-4833-419e-a707-620ea8b937d6";
const itemId = "0f519a02-efaf-4c0e-be11-5fd1e894b178";
const taskId = "68114b8d-1449-4aab-915c-bf8d80453ce9";
const env = { OPENAI_API_KEY: "k", OPENAI_MODEL: "m", ELEVENLABS_API_KEY: "k" } as Env;

interface Sent { method: string; table: string; query: string; body: unknown }

function fakePostgrest(call: { ended_at: string | null; summary: string } | null, storedItems: { id: string; accepted: boolean | null }[] = []) {
  const sent: Sent[] = [];
  const row = call && { id: callId, kind: "manual", conversation_id: null, started_at: "2026-12-08T00:19:15Z", ...call };
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname, search, searchParams } = new URL(url);
    const table = pathname.replace("/rest/v1/", "");
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method: init.method ?? "GET", table, query: search, body });
    if (table === "fm_calls") {
      const matches = row && (searchParams.get("ended_at") !== "is.null" || row.ended_at === null);
      return Promise.resolve(Response.json(matches ? [Object.assign(row, body ?? {})] : []));
    }
    if (table === "fm_call_items") {
      if (init.method === "POST" && Array.isArray(body)) {
        const inserted = body.map((item: object) => ({ id: crypto.randomUUID(), accepted: null, ...item }));
        storedItems.push(...inserted);
        return Promise.resolve(Response.json(inserted));
      }
      const id = searchParams.get("id");
      const accepted = searchParams.get("accepted");
      const items = storedItems.filter((item) => (!id || id === `eq.${item.id}`)
        && (!accepted || accepted === (item.accepted === null ? "is.null" : "not.is.null")));
      if (init.method === "DELETE") {
        storedItems = storedItems.filter((item) => !items.includes(item));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (init.method === "PATCH") items.forEach((item) => Object.assign(item, body));
      return Promise.resolve(Response.json(items));
    }
    if (table === "fm_tasks" && init.method === "POST") {
      return Promise.resolve(Response.json([{ id: taskId, goal: "", load: "normal", created_at: "2026-12-08T00:23:00Z", completed_at: null, ...(body ?? {}) }]));
    }
    return Promise.resolve(Response.json([]));
  });
  return { db, sent };
}

function postCall(db: Db, action: "finish" | "apply", body: object) {
  const app = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("db", db);
      await next();
    })
    .route("/", calls)
    .onError((error, c) => (error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.json({ error: "internal_error" }, 500)));
  return app.request(`/calls/${callId}/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, env);
}

function finish(db: Db, body: object) {
  return postCall(db, "finish", body);
}

const extracted = {
  summary: "今日は18時から水理学",
  items: [{ group: "task", title: "水理学の課題を解く", minutes: 25, dueAt: null, category: "授業", goal: null, taskTitle: null, lasting: false }],
};

function stubUpstreams(options: { conversation?: Response | Error; model?: Response | Error } = {}) {
  const asked: { system: string; user: string }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.includes("elevenlabs")) {
      if (options.conversation instanceof Error) return Promise.reject(options.conversation);
      return Promise.resolve(options.conversation ?? new Response(null, { status: 404 }));
    }
    const request = z.object({ messages: z.array(z.object({ content: z.string() })) }).parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    asked.push({ system: request.messages[0]?.content ?? "", user: request.messages[1]?.content ?? "" });
    if (options.model instanceof Error) return Promise.reject(options.model);
    return Promise.resolve(options.model ?? Response.json({ choices: [{ message: { content: JSON.stringify(extracted) } }] }));
  });
  return asked;
}

async function saveDegradedNotes(db: Db, noted: { group: string; title: string }[]) {
  stubUpstreams({ model: new Response(null, { status: 429 }) });
  const response = await finish(db, { noted });
  expect(response.status).toBe(200);
  const body: { items: { id: string; title: string }[] } = await response.json();
  expect(body).toMatchObject({ degraded: true, call: { ended_at: null } });
  return body.items;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("通話の終了処理", () => {
  it("note_item が一度も呼ばれなくても、端末の文字起こしだけで項目を残す", async () => {
    const asked = stubUpstreams();
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: null, noted: [], transcript: "本人: 水理学の課題を今日やる" });
    expect(response.status).toBe(200);
    const body: { items: { title: string }[] } = await response.json();
    expect(body.items.map((item) => item.title)).toEqual(["水理学の課題を解く"]);
    expect(body).not.toHaveProperty("degraded");
    expect(body).not.toHaveProperty("degradedReason");
    expect(asked[0]?.user).toBe("本人: 水理学の課題を今日やる");
    expect(sent.find((call) => call.method === "PATCH" && call.table === "fm_calls")?.body).toMatchObject({ summary: "今日は18時から水理学" });
  });

  it("モデルが0件を返しても、拾ったメモを既定の詳細で保存して通話を終了する", async () => {
    const result = { summary: extracted.summary, items: [] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { noted: [{ group: "task", title: "課題を提出する" }] });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toHaveProperty("call.ended_at", expect.any(String));
    expect(body).toMatchObject({
      call: { summary: extracted.summary },
      items: [{ item_group: "task", title: "課題を提出する", detail: { minutes: null, dueAt: null, category: null, goal: null, taskTitle: null, lasting: false } }],
    });
  });

  it("モデルがメモの一部だけを返したら、同じキーにはモデルの詳細を使い、残りのメモも保存する", async () => {
    const result = { ...extracted, items: [{ ...extracted.items[0], title: "課題 A を解く" }] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const noted = [{ group: "task", title: "課題　Ａ を解く" }, { group: "memory", title: "昼は図書館" }];
    const response = await finish(db, { noted });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [
        { item_group: "task", title: "課題 A を解く", detail: { minutes: 25, category: "授業" } },
        { item_group: "memory", title: "昼は図書館", detail: { minutes: null, category: null, lasting: false } },
      ],
    });
  });

  it.each([
    ["記録が読めない", Response.json({ status: "processing", transcript: [{ role: "agent", tool_calls: [{}] }, { message: 3 }] })],
    ["接続に失敗した", new TypeError("fetch failed")],
  ])("ElevenLabs で%sときも、拾ったメモと端末の文字起こしで続ける", async (_, conversation) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const asked = stubUpstreams({ conversation });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: "conv_1", noted: [{ group: "task", title: "水理学" }], transcript: "本人: 端末の記録" });
    expect(response.status).toBe(200);
    expect(asked[0]?.user).toBe("本人: 端末の記録");
    expect(asked[0]?.system).toContain("task:水理学");
  });

  it("ElevenLabs の記録では、道具の呼び出しだけの発話（message が null）を飛ばして文字起こしにする", async () => {
    const asked = stubUpstreams({
      conversation: Response.json({
        status: "done",
        transcript: [
          { role: "user", message: "まあ一旦それで" },
          { role: "agent", message: null, tool_calls: [{ tool_name: "note_item" }] },
          { role: "agent", message: "水理学は十八時からで決まりね" },
        ],
      }),
    });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    await finish(db, { conversationId: "conv_1", noted: [], transcript: "" });
    expect(asked[0]?.user).toBe("本人: まあ一旦それで\nキャラクター: 水理学は十八時からで決まりね");
  });

  it("抽出に失敗したら理由を返し、通話を終わったことにしない（あとでやり直せる）", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model: new Response("{}", { status: 429 }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: "conv_1", noted: [], transcript: "本人: 水理学" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "model_error" });
    expect(sent.filter((call) => call.method !== "GET")).toEqual([]);
    expect(log.mock.calls).toContainEqual(["OpenAI", "chat_completions", 429]);
  });

  it.each([
    ["429", new Response(null, { status: 429 })],
    ["404", new Response(null, { status: 404 })],
    ["接続失敗", new TypeError("fetch failed")],
  ])("モデルの %s では、通話中のメモを保存し、通話は再実行できるように残す", async (_, model) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const noted = [{ group: "task", title: "課題を提出する" }, { group: "memory", title: "朝は図書館で勉強する" }];
    const response = await finish(db, { noted });
    expect(response.status).toBe(200);
    const items = noted.map(({ group, title }) => ({
      call_id: callId, item_group: group, title,
      detail: { minutes: null, dueAt: null, category: null, goal: null, taskTitle: null, lasting: false },
    }));
    expect(await response.json()).toMatchObject({
      call: { id: callId, summary: "", ended_at: null }, items, transcript: "", degraded: true, degradedReason: "model_error",
    });
    expect(sent.filter((call) => call.method !== "GET")).toMatchObject([
      { method: "DELETE", table: "fm_call_items", query: `?call_id=eq.${callId}&accepted=is.null` },
      { method: "POST", table: "fm_call_items", body: items },
    ]);
  });

  it("出力が途中で切れても、拾ったメモを確認すると25分のタスクになる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: '{"summary":"今日は' } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const title = "水理学の課題を解く";
    const response = await finish(db, { noted: [{ group: "task", title }] });
    expect(response.status).toBe(200);
    const body: { items: { id: string }[] } = await response.json();
    expect(body).toMatchObject({ degraded: true, degradedReason: "model_output_invalid", call: { ended_at: null } });
    const applied = await postCall(db, "apply", { acceptedIds: body.items.map((item) => item.id) });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toEqual({ applied: 1 });
    expect(sent.find((call) => call.method === "POST" && call.table === "fm_tasks")?.body).toMatchObject({ title, source: "call" });
    expect(sent.find((call) => call.method === "POST" && call.table === "fm_task_steps")?.body).toEqual([
      { task_id: taskId, title, minutes: 25, position: 0 },
    ]);
  });

  it.each([
    { label: "途中で切れた出力", model: Response.json({ choices: [{ message: { content: '{"summary":"今日は' } }] }), code: "model_output_invalid" },
    { label: "200 の HTML", model: new Response("<html></html>"), code: "model_output_invalid" },
    { label: "モデルの接続失敗", model: new TypeError("fetch failed"), code: "model_error" },
  ])("メモが無ければ $label は 502 と $code を返す", async ({ model, code }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: null, noted: [], transcript: "本人: 水理学" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: code });
  });

  it("確認済みのまま終了していない通話の再実行で、採用・却下した候補を除き、新しい候補と要約を保存する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const task = { group: "task", title: "水理学 Ａ の課題" };
    const memory = { group: "memory", title: "昼は図書館" };
    const noted = [task, memory];
    const stored = [
      { id: itemId, accepted: true, item_group: task.group, title: task.title },
      { id: crypto.randomUUID(), accepted: false, item_group: memory.group, title: memory.title },
    ];
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, stored);

    const title = "  水理学   A　の課題  ";
    const candidates = [{ group: "task", title }, memory, { group: "plan", title: task.title }];
    const result = { ...extracted, items: candidates.map((item) => ({ ...extracted.items[0], ...item })) };
    const asked = stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const response = await finish(db, { noted, transcript: "本人: 課題の日程も決めた" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ item_group: "plan", title: task.title }] });
    expect(asked).toHaveLength(1);
    const confirmedLine = asked[0]?.system.split("\n").find((line) => line.includes("確認した項目"));
    expect(confirmedLine).toContain(`task:${task.title}`);
    expect(confirmedLine).toContain(`memory:${memory.title}`);
    expect(asked[0]?.system).toContain("通話中に拾ったメモ（title を変えずに items に含める）: なし");
    const writes = sent.filter((call) => call.method !== "GET");
    expect(writes).toMatchObject([
      { method: "DELETE", table: "fm_call_items", query: `?call_id=eq.${callId}&accepted=is.null` },
      { method: "POST", table: "fm_call_items", body: [{ item_group: "plan", title: task.title }] },
      { method: "PATCH", table: "fm_calls", body: { summary: extracted.summary } },
    ]);
    expect(writes[2]?.body).toHaveProperty("ended_at", expect.any(String));
  });

  it.each([
    { code: "model_error", noted: [{ group: "task", title: "課題を提出する" }], model: new Response(null, { status: 429 }) },
    { code: "model_output_invalid", noted: [], model: Response.json({ choices: [] }) },
  ])("全件確認済みなら再抽出が $code でも、確認し直す項目がないため通話を終了する", async ({ code, noted, model }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const stored = [{ id: itemId, item_group: "task", title: "課題を提出する", accepted: false }];
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, stored);
    const asked = stubUpstreams({ model });
    const response = await finish(db, { conversationId: "conv_1", noted });
    expect(asked).toHaveLength(1);
    expect(response.status).toBe(200);
    const body: { call: { ended_at: string } } = await response.json();
    expect(body.call.ended_at).toBeTypeOf("string");
    expect(body).toMatchObject({
      degraded: true, degradedReason: code, items: [],
      call: { summary: "", conversation_id: "conv_1" },
    });
    expect(sent.filter((call) => call.method !== "GET")).toMatchObject([
      { method: "DELETE", table: "fm_call_items", query: `?call_id=eq.${callId}&accepted=is.null` },
      { method: "PATCH", table: "fm_calls", body: { conversation_id: "conv_1", ended_at: body.call.ended_at } },
    ]);
  });

  it("縮退後に一部だけ確認済みで再抽出に失敗したら、まだ確認していないメモだけを保存する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const noted = [{ group: "task", title: "課題 Ａ を提出する" }, { group: "memory", title: "昼は図書館" }];
    const [first] = await saveDegradedNotes(db, noted);
    assert.isDefined(first);
    await db.update("fm_call_items", `id=eq.${first.id}`, { accepted: false }, callItemRow);

    stubUpstreams({ model: new Response(null, { status: 429 }) });
    const beforeRetry = sent.length;
    const response = await finish(db, { noted: [{ group: "task", title: "課題  A　を提出する" }, noted[1]] });
    expect(response.status).toBe(200);
    const remaining = [{ item_group: "memory", title: "昼は図書館" }];
    expect(await response.json()).toMatchObject({ degraded: true, call: { ended_at: null }, items: remaining });
    expect(sent.slice(beforeRetry).filter((call) => call.method !== "GET")).toMatchObject([
      { method: "DELETE", table: "fm_call_items", query: `?call_id=eq.${callId}&accepted=is.null` },
      { method: "POST", table: "fm_call_items", body: remaining },
    ]);
  });

  it("やり直しが二重に届いても抽出を繰り返さず、残っている項目を返す", async () => {
    const asked = stubUpstreams();
    const stored = [{ id: itemId, call_id: callId, item_group: "task", title: "水理学の課題を解く", detail: {}, accepted: null }];
    const { db, sent } = fakePostgrest({ ended_at: "2026-12-08T00:22:30Z", summary: "済" }, stored);
    const response = await finish(db, { conversationId: "conv_1", noted: [], transcript: "本人: 水理学" });
    const body: { items: { id: string }[] } = await response.json();
    expect(body.items.map((item) => item.id)).toEqual([itemId]);
    expect(asked).toEqual([]);
    expect(sent.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("前回の途中で残った未確認の項目は、やり直しで置き換える", async () => {
    stubUpstreams();
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    await finish(db, { conversationId: null, noted: [], transcript: "本人: 水理学" });
    const writes = sent.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.table}`);
    expect(writes).toEqual(["DELETE fm_call_items", "POST fm_call_items", "PATCH fm_calls"]);
    expect(sent.find((call) => call.method === "DELETE")?.query).toBe(`?call_id=eq.${callId}&accepted=is.null`);
  });

  it("話した記録も拾ったメモも無い通話は、モデルに聞かずに断る", async () => {
    const asked = stubUpstreams();
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: null, noted: [], transcript: "" });
    expect(response.status).toBe(422);
    expect(asked).toEqual([]);
  });

  it("自分の通話でなければ 404 を返す", async () => {
    stubUpstreams();
    const { db, sent } = fakePostgrest(null);
    const response = await finish(db, { conversationId: null, noted: [{ group: "task", title: "水理学" }], transcript: "本人: 水理学" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "call_not_found" });
    expect(sent.filter((call) => call.method !== "GET")).toEqual([]);
  });
});

describe("通話の確認結果の反映", () => {
  it("メモ30件と抽出項目20件を大文字の ID で選んでも、50件すべてをタスクとして反映する", async () => {
    const items = Array.from({ length: 50 }, (_, index) => ({
      id: crypto.randomUUID(), call_id: callId, item_group: "task", title: `課題${String(index + 1)}`, detail: {}, accepted: null,
    }));
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, items);
    const response = await postCall(db, "apply", { acceptedIds: items.map((item) => item.id.toUpperCase()) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: items.length });
    expect(sent.filter((call) => call.method === "POST" && call.table === "fm_tasks").map((call) => call.body))
      .toMatchObject(items.map((item) => ({ title: item.title, source: "call" })));
    for (const item of items) expect(item.accepted).toBe(true);
  });

  it.each([null, "2026-12-08T00:22:30Z"])("全件を見送っても確認は完了し、終了時刻（%s）が空のときだけ現在時刻を入れる", async (endedAt) => {
    const now = "2026-12-08T01:00:00.000Z";
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const items = [{ id: itemId, call_id: callId, item_group: "task", title: "課題を提出する", detail: {}, accepted: null }];
    const { db } = fakePostgrest({ ended_at: endedAt, summary: "" }, items);
    const response = await postCall(db, "apply", { acceptedIds: [] });
    expect(await response.json()).toEqual({ applied: 0 });
    expect(items[0]?.accepted).toBe(false);
    const [call] = await db.select("fm_calls", `select=*&id=eq.${callId}`, callRow);
    expect(call).toMatchObject({ ended_at: endedAt ?? now, summary: "" });
  });
});
