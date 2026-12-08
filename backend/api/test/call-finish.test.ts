import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import type { Env } from "../src/env";
import { HttpError } from "../src/http";
import { calls } from "../src/routes/calls";

const callId = "c5568d62-4833-419e-a707-620ea8b937d6";
const itemId = "0f519a02-efaf-4c0e-be11-5fd1e894b178";
const taskId = "68114b8d-1449-4aab-915c-bf8d80453ce9";
const env = { OPENAI_API_KEY: "k", OPENAI_MODEL: "m", ELEVENLABS_API_KEY: "k" } as Env;

interface Sent { method: string; table: string; query: string; body: unknown }

function fakePostgrest(call: { ended_at: string | null; summary: string } | null, storedItems: object[] = []) {
  const sent: Sent[] = [];
  const row = call && { id: callId, kind: "manual", conversation_id: null, started_at: "2026-12-08T00:19:15Z", ...call };
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname, search } = new URL(url);
    const table = pathname.replace("/rest/v1/", "");
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method: init.method ?? "GET", table, query: search, body });
    if (init.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    if (table === "fm_calls") return Promise.resolve(Response.json(row ? [{ ...row, ...(body ?? {}) }] : []));
    if (table === "fm_call_items" && init.method === "POST" && Array.isArray(body)) {
      storedItems = body.map((item: object) => ({ id: crypto.randomUUID(), accepted: null, ...item }));
    }
    if (table === "fm_call_items") return Promise.resolve(Response.json(storedItems));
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

function stubUpstreams(options: { conversation?: Response; model?: Response } = {}) {
  const asked: { system: string; user: string }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.includes("elevenlabs")) return Promise.resolve(options.conversation ?? new Response(null, { status: 404 }));
    const request = z.object({ messages: z.array(z.object({ content: z.string() })) }).parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    asked.push({ system: request.messages[0]?.content ?? "", user: request.messages[1]?.content ?? "" });
    return Promise.resolve(options.model ?? Response.json({ choices: [{ message: { content: JSON.stringify(extracted) } }] }));
  });
  return asked;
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
    expect(asked[0]?.user).toBe("本人: 水理学の課題を今日やる");
    expect(sent.find((call) => call.method === "PATCH" && call.table === "fm_calls")?.body).toMatchObject({ summary: "今日は18時から水理学" });
  });

  it("ElevenLabs の記録が読めない形でも、端末の文字起こしで続ける", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const asked = stubUpstreams({ conversation: Response.json({ status: "processing", transcript: [{ role: "agent", tool_calls: [{}] }, { message: 3 }] }) });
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

  it.each([429, 404])("モデルが %i を返しても、通話中のメモを保存してから通話を終了する", async (status) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model: new Response(null, { status }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const noted = [{ group: "task", title: "課題を提出する" }, { group: "memory", title: "朝は図書館で勉強する" }];
    const response = await finish(db, { noted });
    expect(response.status).toBe(200);
    const items = noted.map(({ group, title }) => ({
      call_id: callId, item_group: group, title,
      detail: { minutes: null, dueAt: null, category: null, goal: null, taskTitle: null, lasting: false },
    }));
    expect(await response.json()).toMatchObject({ call: { id: callId, summary: "" }, items, transcript: "" });
    expect(sent.filter((call) => call.method !== "GET")).toMatchObject([
      { method: "DELETE", table: "fm_call_items", query: `?call_id=eq.${callId}&accepted=is.null` },
      { method: "POST", table: "fm_call_items", body: items },
      { method: "PATCH", table: "fm_calls", body: { summary: "" } },
    ]);
  });

  it("出力が途中で切れても、拾ったメモを確認すると25分のタスクになる", async () => {
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: '{"summary":"今日は' } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const title = "水理学の課題を解く";
    const response = await finish(db, { noted: [{ group: "task", title }] });
    expect(response.status).toBe(200);
    const body: { items: { id: string }[] } = await response.json();
    const applied = await postCall(db, "apply", { acceptedIds: body.items.map((item) => item.id) });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toEqual({ applied: 1 });
    expect(sent.find((call) => call.method === "POST" && call.table === "fm_tasks")?.body).toMatchObject({ title, source: "call" });
    expect(sent.find((call) => call.method === "POST" && call.table === "fm_task_steps")?.body).toEqual([
      { task_id: taskId, title, minutes: 25, position: 0 },
    ]);
  });

  it("途中で切れた出力は model_output_invalid として返す", async () => {
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: '{"summary":"今日は' } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: null, noted: [], transcript: "本人: 水理学" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "model_output_invalid" });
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
