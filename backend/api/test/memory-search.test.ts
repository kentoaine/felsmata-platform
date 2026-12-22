import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256Hex } from "../src/hash";
import type { BusyInterval, CallKind } from "../src/models";
import { AI_CONSENT_VERSION } from "../src/routes/profile";
import { fakeScheduler } from "./fake-scheduler";
import { app } from "../src/index";
import { Db } from "../src/db";
import { relatedTaskMemories } from "../src/memory-search";
import { background, fakeDb, request, userId } from "./group-request";

const now = "2026-12-16T09:00:00+09:00";
const model = "sarashina3-embedding";
const event = (title: string) => ({ title, start: "2026-12-16T13:00:00+09:00", end: "2026-12-16T14:00:00+09:00" });
const task = (title: string) => ({
  id: crypto.randomUUID(), title, goal: "架空のゴール", due_at: null, category_id: null, created_at: now,
  planned_at: now, completed_at: null, status: "open", load: "normal", source: "manual", decompose_failed: false, fm_task_steps: [],
});
const memory = (body: string, minutesAgo = 0) => ({
  id: crypto.randomUUID(), kind: "long", body, created_at: new Date(Date.parse(now) - minutesAgo * 60000).toISOString(), expires_at: null,
});
const facts = Array.from({ length: 60 }, (_, i) => ({
  ...memory("教材" + String(i), i), context_kind: i % 2 ? "fact" : null, context: null,
}));
const matches = [...facts.slice(40, 41), ...facts.slice(20, 34).reverse(), ...facts.slice(2, 3)];
const preferences = [
  { ...memory("場所の好み", 100), context_kind: "place", context: { place: "home", stance: "avoid", load: "heavy" } },
  {
    ...memory("時間の好み", 200), context_kind: "time",
    context: { startMinute: 700, endMinute: 900, weekdays: null, stance: "suits", load: "light" }
  },
  ...Array.from({ length: 42 }, (_, i) => ({ ...memory("進め方" + String(i), i + 300), context_kind: "way", context: null })),
];
const short = { ...memory("今週のこと"), kind: "short", expires_at: "2026-12-18T09:00:00+09:00" };
const vector = [3, 4, ...Array<number>(1534).fill(0)];
const embedded = new TextEncoder().encode(JSON.stringify({ data: [{ embedding: vector }] }));
const factLines = (rows: { body: string }[]) => rows.map(item => "覚えていること: " + item.body);
const queryBody = z.strictObject({ model: z.literal(model), task_type: z.literal("RETRIEVAL_QUERY"), input: z.string() });
const savedQuery = z.strictObject({ model: z.literal(model), text_hash: z.string(), used_at: z.iso.datetime(), embedding: z.string() });
const read = (init: RequestInit): unknown => JSON.parse(typeof init.body === "string" ? init.body : "null");
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fixture(options: {
  consent?: string | null; consentAt?: string | null; key?: string; count?: number; tasks?: object[];
  reply?: (init: RequestInit) => Response; search?: () => Response; cacheStatus?: number; slots?: number; style?: () => Response;
} = {}) {
  const profile = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
    morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
    ai_consent_version: options.consent === undefined ? AI_CONSENT_VERSION : options.consent,
    ai_consent_at: options.consentAt === undefined ? now : options.consentAt,
  };
  const work = background();
  const cache = new Map<string, string>();
  let active = 0;
  let maxActive = 0;
  const db = fakeDb().mockImplementation((url, init) => {
    if (url.hostname === "api.elevenlabs.io") return Response.json({ token: "" });
    if (url.hostname === "api.typesafe.ai" && options.style) return options.style();
    if (url.hostname === "api.sarashina.ai") {
      if (options.reply) return options.reply(init);
      active++;
      maxActive = Math.max(active, maxActive);
      return new Response(new ReadableStream({
        pull(controller) {
          controller.enqueue(embedded);
          controller.close();
          active--;
        },
      }));
    }
    const query = url.searchParams;
    switch (url.pathname.slice("/rest/v1/".length)) {
      case "fm_profiles": return Response.json([profile]);
      case "fm_calls": return Response.json(init.method === "GET" ? [] : [
        { id: crypto.randomUUID(), kind: "morning", started_at: now, ended_at: null, summary: "", conversation_id: null },
      ]);
      case "fm_tasks": return Response.json(options.tasks ?? []);
      case "fm_memories": {
        if (query.get("kind") === "eq.short") return Response.json([short]);
        if (query.get("context_kind") === "eq.time") return Response.json([]);
        if (query.has("context_kind")) return Response.json(preferences);
        return Response.json(facts.slice(0, Math.min(options.count ?? facts.length, Number(query.get("limit")))));
      }
      case "fm_query_embeddings": {
        if (options.cacheStatus) return Response.json({}, { status: options.cacheStatus });
        if (init.method === "PATCH") {
          return Response.json(Array.from(cache, ([text_hash, id]) => ({ text_hash, id }))
            .filter(row => query.get("text_hash")?.includes(row.text_hash)));
        }
        return Response.json(savedQuery.array().parse(read(init)).map(({ text_hash }) => {
          const id = crypto.randomUUID();
          cache.set(text_hash, id);
          return { id, text_hash };
        }));
      }
      case "rpc/fm_reserve_query_embeddings": return Response.json(options.slots ?? z.object({ p_count: z.int() }).parse(read(init)).p_count);
      case "rpc/fm_related_task_memories": return options.search?.() ?? Response.json(matches);
      default: return Response.json([]);
    }
  });
  const sent = (path: string) => db.mock.calls.filter(([url]) => url.pathname.endsWith("/" + path));
  return {
    sent, cache, work, maxActive: () => maxActive,
    inputs: () => sent("embeddings").map(([, init]) => queryBody.parse(read(init)).input),
    async start(events: BusyInterval[] = [event("ゼミ")], kind: CallKind = "morning") {
      const response = await request("POST", "/v1/calls", {
        now, kind, events, localMemories: ["端末の控え", short.body],
      }, { ctx: work.ctx, bindings: { ...fakeScheduler().bindings, SUPABASE_SERVICE_ROLE_KEY: "service-fixture", SARASHINA_API_KEY: options.key ?? "fixture", TYPESAFE_API_KEY: options.style ? "fixture" : "" } });
      expect(response.status).toBe(201);
      const { variables } = z.object({ variables: z.object({ memory: z.string() }) }).parse(await response.json());
      const lines = variables.memory.split("\n");
      return { lines, selected: lines.filter(line => line.startsWith("覚えていること: ")) };
    },
  };
}

it.each([{ consent: null }, { consent: "ai-v1" }, { consentAt: null }])("同意なしでは検索・外部送信しない %#", async options => {
  const state = fixture({ ...options, tasks: [task("教材を読む")] });
  expect((await state.start()).selected).toEqual(factLines(facts.slice(0, 40)));
  expect(state.work.waits).toHaveLength(0);
  expect(state.inputs()).toEqual([]);
  expect(state.sent("fm_related_task_memories")).toHaveLength(0);
});

it("対象外の文はタスク・予定ともに検索に使わず、新着は40件だけ読む", async () => {
  const state = fixture({ tasks: [task("通院"), { ...task("資料"), goal: "血圧" }] });
  const result = await state.start([event("血圧"), event(" "), { ...event("除外"), noTaskOnly: true }]);
  expect(result.selected).toEqual(factLines(facts.slice(0, 40)));
  expect(state.sent("fm_related_task_memories")).toHaveLength(0);
  expect(state.sent("fm_query_embeddings")).toHaveLength(0);
  const response = await request("GET", "/v1/memories");
  const rows = z.object({ memories: z.array(z.object({ body: z.string() })) }).parse(await response.json());
  expect(rows.memories).toHaveLength(40 + preferences.length + 1);
  expect(state.sent("fm_memories").filter(([url]) => url.searchParams.has("or")).map(([url]) => url.searchParams.get("limit")))
    .toEqual(["40", "40"]);
});

it.each([0, 2, 40, 41])("事実が %i 件でも保存結果を読み、進め方と事実をそれぞれ先頭に移す", async count => {
  const active = task("研究の課題");
  const state = fixture({
    count, tasks: [active], key: "", search: () =>
      Response.json([preferences.at(-1), ...facts.slice(0, count).slice(-1)])
  });
  const { selected, lines } = await state.start([]);
  expect(state.sent("fm_related_task_memories").map(([, init]) => read(init)))
    .toEqual([{ p_task_ids: [active.id], p_query_hashes: [], p_model: model, p_limit: 16 }]);
  expect(state.work.waits).toHaveLength(0);
  expect(state.inputs()).toEqual([]);
  if (count) expect(selected[0]).toBe("覚えていること: 教材" + String(count - 1));
  expect(lines[lines.indexOf("【進め方】") + 1]).toBe("・進め方41");
  expect(lines.filter(line => line === "・進め方41")).toHaveLength(1);
});

it("上位16件、重複しない最新8件、好み・短期・端末の行を残す。通話中の読み出しは RPC 1回", async () => {
  const active = task("研究の課題");
  const state = fixture({ tasks: [active] });
  const { selected, lines } = await state.start([]);
  expect(selected).toEqual(factLines([...matches, ...facts.slice(0, 2), ...facts.slice(3, 9)]));
  expect(lines.filter(line => line.startsWith("・"))).toEqual(preferences.map(row => "・" + row.body));
  expect(lines.slice(-2)).toEqual(["最近のこと: 今週のこと", "本人の端末の記録: 端末の控え"]);
  expect(state.sent("fm_related_task_memories")).toHaveLength(1);
  expect(state.sent("completions")).toHaveLength(0);
  expect(state.inputs()).toEqual([]);
});

it("着手の約束を先頭に未完了の ID を8つまで選び、DB に題名を送らない", async () => {
  const target = task("着手を約束");
  const rest = Array.from({ length: 10 }, (_, i) => ({ ...task("発表" + String(i)), planned_at: null }));
  const earlier = { ...task("通院"), planned_at: "2026-12-16T08:20:00+09:00" };
  const state = fixture({ tasks: [earlier, { ...task("完了済み"), status: "done", completed_at: now }, ...rest, target] });
  await state.start([], "nudge");
  expect(state.sent("fm_related_task_memories").map(([, init]) => read(init))).toEqual([{
    p_task_ids: [target.id, ...rest.slice(0, 7).map(row => row.id)], p_query_hashes: [], p_model: model, p_limit: 16,
  }]);
});

it("今日の予定名のハッシュだけで検索し、未取得分は空き枠の範囲で並列に保存する", async () => {
  const state = fixture({ slots: 2 });
  const events = [
    event("ゼミ"), event(" ゼミ　"), event("メール a@example.invalid"), event("病院"),
    { ...event("作業を置かない"), noTaskOnly: true },
    { title: "前日", start: "2026-12-16T02:00:00+09:00", end: "2026-12-16T04:00:00+09:00" },
    { title: "翌日", start: "2026-12-17T04:00:00+09:00", end: "2026-12-17T05:00:00+09:00" },
    { title: "日付をまたぐ予定", start: "2026-12-17T00:00:00+09:00", end: "2026-12-17T01:00:00+09:00" },
    event("次の発表"),
  ];
  await state.start(events);
  await state.work.finish();
  expect(state.sent("fm_reserve_query_embeddings").map(([, init]) => read(init)))
    .toEqual([{ p_user_id: userId, p_count: 3 }]);
  expect(state.inputs()).toHaveLength(2);
  expect(state.maxActive()).toBe(2);
  expect([...state.cache.keys()]).toEqual(await Promise.all(state.inputs().map(sha256Hex)));
  const hashes = await Promise.all(["ゼミ", "日付をまたぐ予定", "次の発表"].map(sha256Hex));
  const search = z.object({ p_query_hashes: z.string().array() }).parse(read(state.sent("fm_related_task_memories")[0]?.[1] ?? {}));
  expect(search.p_query_hashes.sort()).toEqual(hashes.sort());
  for (const [url, init] of state.sent("fm_query_embeddings")) {
    expect(url.searchParams.get("select")).toBe("text_hash");
    if (init.method === "POST") {
      expect(url.searchParams.get("on_conflict")).toBe("user_id,text_hash,model");
      const saved = savedQuery.array().parse(read(init));
      expect(saved.map(item => z.number().array().parse(JSON.parse(item.embedding)).slice(0, 2))).toEqual([[0.6, 0.8], [0.6, 0.8]]);
    }
    expect(url.href + JSON.stringify(read(init))).not.toMatch(/ゼミ|予定|発表/u);
  }
  await state.start(state.inputs().map(event));
  await state.work.finish();
  expect(state.inputs()).toHaveLength(2);
  expect(state.sent("fm_reserve_query_embeddings")).toHaveLength(1);
});

it("予約枠がなければ予定名を送らず、検索結果は使う", async () => {
  const state = fixture({ slots: 0 });
  expect((await state.start()).selected).toHaveLength(24);
  await state.work.finish();
  expect(state.inputs()).toEqual([]);
});

it("予定名の埋め込みを待たず通話を開始する", async () => {
  let release: (() => void) | undefined;
  const state = fixture({
    reply: () => new Response(new ReadableStream({
      start(controller) {
        release = () => { controller.enqueue(embedded); controller.close(); };
      },
    }))
  });
  const { selected } = await state.start();
  expect(selected).toHaveLength(24);
  expect(state.work.waits).toHaveLength(1);
  expect(state.cache.size).toBe(0);
  release?.();
  await state.work.finish();
  expect(state.cache.size).toBe(1);
});

it("通話の進め方を選んでいる間に検索し、該当が少ないときも直近の8件を補う", async () => {
  let release: (() => void) | undefined;
  let parallel = false;
  const state = fixture({
    style: () => new Response(new ReadableStream({
      start(controller) {
        release = () => {
          const answer = { type: "choice", choice: "one_only", probabilities: { confirm_all: 0.05, one_only: 0.9, reduce: 0.05 }, confidence: 0.85 };
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ model: "jev-1.13.0", answers: { style: answer } })));
          controller.close();
        };
      },
    })),
    search: () => {
      parallel = !!release;
      release?.();
      return Response.json(matches.slice(0, 1));
    },
  });
  const { selected } = await state.start();
  await state.work.finish();
  expect(parallel).toBe(true);
  expect(selected).toEqual(factLines([...matches.slice(0, 1), ...facts.slice(0, 8)]));
});

it.each([
  { search: () => Response.json([]) }, { search: () => Response.json({}, { status: 503 }) }, { search: () => Response.json([short]) },
  { search: () => Response.json([memory("体調の話"), memory("架空町1-2-3")]) },
])("DB の失敗・結果なし・不適切な記憶では直近40件に戻る %#", async options => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ ...options, tasks: [task("ゼミ")] });
  expect((await state.start([])).selected).toEqual(factLines(facts.slice(0, 40)));
});

it("検索が期限を過ぎた場合も201を返す", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 500 ? deadline.signal : new AbortController().signal);
  const state = fixture({ tasks: [task("発表")], search: () => { deadline.abort(); return Response.json(matches); } });
  expect((await state.start([])).selected).toEqual(factLines(facts.slice(0, 40)));
  expect(state.sent("fm_related_task_memories")[0]?.[1].signal).toBe(deadline.signal);
});

it("共通入口はタスクの重複と件数を制限し、本文を送信しない", async () => {
  const calls: unknown[] = [];
  const db = new Db("https://db.example.invalid", "fixture", "fixture", (_, init) => {
    calls.push(read(init));
    return Promise.resolve(Response.json(matches.slice(0, 3)));
  });
  const id = crypto.randomUUID();
  expect(await relatedTaskMemories(db, [])).toEqual([]);
  expect(await relatedTaskMemories(db, [id, id], { limit: 3 })).toEqual(matches.slice(0, 3));
  expect(calls).toEqual([{ p_task_ids: [id], p_query_hashes: [], p_model: model, p_limit: 3 }]);
});

it("件数 API は本人の JWT で1回だけ読み、追加の文章や利用者の指定を透過しない", async () => {
  const item = { taskId: crypto.randomUUID(), linkCount: 0, lastCalculatedAt: null };
  const counts = { memoryCount: 4, embeddedMemoryCount: 3, taskCount: 1, embeddedTaskCount: 0, lastCalculatedAt: null, lastEmbeddedAt: now };
  const db = fakeDb({ ...counts, body: "非公開", tasks: [{ ...item, title: "題名", goal: "目的" }] });
  const route = "/v1/memories/search-status";
  expect((await app.request(route)).status).toBe(401);
  const response = await request("GET", route + "?user_id=" + crypto.randomUUID());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ ...counts, tasks: [item] });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, read(init)])).toEqual([
    ["/rest/v1/rpc/fm_memory_search_status", { p_model: model }],
  ]);
});
