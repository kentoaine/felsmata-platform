import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256Hex } from "../src/hash";
import type { BusyInterval, CallKind } from "../src/models";
import { AI_CONSENT_VERSION } from "../src/routes/profile";
import { fakeScheduler } from "./fake-scheduler";
import { fakeDb, request, userId } from "./group-request";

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
  { ...memory("時間の好み", 200), context_kind: "time",
    context: { startMinute: 700, endMinute: 900, weekdays: null, stance: "suits", load: "light" } },
  ...Array.from({ length: 42 }, (_, i) => ({ ...memory("進め方" + String(i), i + 300), context_kind: "way", context: null })),
];
const short = { ...memory("今週のこと"), kind: "short", expires_at: "2026-12-18T09:00:00+09:00" };
const vector = [3, 4, ...Array<number>(1534).fill(0)];
const embedded = new TextEncoder().encode(JSON.stringify({ data: [{ embedding: vector }] }));
const factLines = (rows: { body: string }[]) => rows.map(item => "覚えていること: " + item.body);
const queryBody = z.strictObject({ model: z.literal(model), task_type: z.literal("RETRIEVAL_QUERY"), input: z.string() });
const savedQuery = z.strictObject({ model: z.literal(model), text_hash: z.string(), used_at: z.iso.datetime(), embedding: z.number().array() });
const read = (init: RequestInit): unknown => JSON.parse(typeof init.body === "string" ? init.body : "null");
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fixture(options: {
  consent?: string | null; consentAt?: string | null; key?: string; count?: number; tasks?: object[];
  reply?: (init: RequestInit) => Response; search?: () => Response; cacheStatus?: number; style?: () => Response;
} = {}) {
  const profile = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
    morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
    ai_consent_version: options.consent === undefined ? AI_CONSENT_VERSION : options.consent,
    ai_consent_at: options.consentAt === undefined ? now : options.consentAt,
  };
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
      case "rpc/fm_search_call_memories": return options.search?.() ?? Response.json(matches);
      default: return Response.json([]);
    }
  });
  const sent = (path: string) => db.mock.calls.filter(([url]) => url.pathname.endsWith("/" + path));
  return {
    sent, cache, maxActive: () => maxActive,
    inputs: () => sent("embeddings").map(([, init]) => queryBody.parse(read(init)).input),
    async start(events: BusyInterval[] = [event("ゼミ")], kind: CallKind = "morning") {
      const response = await request("POST", "/v1/calls", {
        now, kind, events, localMemories: ["端末の控え", short.body],
      }, { bindings: { ...fakeScheduler().bindings, SARASHINA_API_KEY: options.key ?? "fixture", TYPESAFE_API_KEY: options.style ? "fixture" : "" } });
      expect(response.status).toBe(201);
      const { variables } = z.object({ variables: z.object({ memory: z.string() }) }).parse(await response.json());
      const lines = variables.memory.split("\n");
      return { lines, selected: lines.filter(line => line.startsWith("覚えていること: ")) };
    },
  };
}

it.each([
  { consent: null }, { consent: "ai-v1" }, { consentAt: null }, { key: " " }, { count: 40 }, { count: 2 },
])("未同意・設定なし・事実40件以下なら好みが多くても検索しない %#", async options => {
  const state = fixture(options);
  const { selected } = await state.start();
  expect(selected).toEqual(factLines(facts.slice(0, options.count ?? 40)));
  expect(state.inputs()).toEqual([]);
  expect(state.sent("fm_query_embeddings")).toHaveLength(0);
  expect(state.sent("fm_search_call_memories")).toHaveLength(0);
});

it("問いがなければキャッシュも読まず、通話に渡す事実だけを40件に絞る", async () => {
  const state = fixture({ tasks: [task("通院")] });
  const result = await state.start([event("血圧"), event(" "), { ...event("除外"), noTaskOnly: true }]);
  expect(result.selected).toEqual(factLines(facts.slice(0, 40)));
  expect(state.inputs()).toEqual([]);
  expect(state.sent("fm_query_embeddings")).toHaveLength(0);
  const memories = await request("GET", "/v1/memories");
  const rows = z.object({ memories: z.array(z.object({ body: z.string() })) }).parse(await memories.json());
  expect(rows.memories).toHaveLength(40 + preferences.length + 1);
  expect(state.sent("fm_memories").filter(([url]) => url.searchParams.has("or")).map(([url]) => url.searchParams.get("limit")))
    .toEqual(["41", "40"]);
});

it("事実41件から検索順位の16件と重複しない最新8件を渡し、好み・短期・端末の行は従来どおり残す", async () => {
  const state = fixture({ count: 41, tasks: [task("研究の課題")] });
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const { selected, lines } = await state.start();
  expect(selected).toEqual(factLines([...matches, ...facts.slice(0, 2), ...facts.slice(3, 9)]));
  expect(lines.filter(line => line.startsWith("・"))).toEqual(preferences.map(row => "・" + row.body));
  expect(lines.slice(-2)).toEqual(["最近のこと: 今週のこと", "本人の端末の記録: 端末の控え"]);
  const search = state.sent("fm_search_call_memories");
  expect(search).toHaveLength(1);
  expect(search.map(([, init]) => read(init))).toEqual([{ p_model: model, p_limit: 16, p_query_ids: [...state.cache.values()] }]);
  const requests = [...state.sent("embeddings"), ...state.sent("fm_query_embeddings"), ...search];
  const signals = new Set(requests.map(([, init]) => init.signal));
  expect(timeout.mock.calls.filter(([ms]) => ms === 1000)).toHaveLength(1);
  expect(signals.size).toBe(1);
  expect(signals.has(undefined)).toBe(false);
});

it("対象の予定・未完了タスクの名前だけを並列に送り、同じ問いの本文は保存も再送もしない", async () => {
  const state = fixture({ tasks: [
    task("ゼミの資料"), task("体調の記録"), task("電話 03 0000 0000"), { ...task("完了済み"), status: "done", completed_at: now },
  ] });
  const events = [
    event("ゼミ"), event(" ゼミ　"), event("メール a@example.invalid"), event("病院"),
    { ...event("作業を置かない"), noTaskOnly: true },
    { title: "前日", start: "2026-12-16T02:00:00+09:00", end: "2026-12-16T04:00:00+09:00" },
    { title: "翌日", start: "2026-12-17T04:00:00+09:00", end: "2026-12-17T05:00:00+09:00" },
    { title: "日付をまたぐ予定", start: "2026-12-17T00:00:00+09:00", end: "2026-12-17T01:00:00+09:00" },
  ];
  await state.start(events);
  const first = state.inputs();
  expect([...first].sort()).toEqual(["ゼミの資料", "ゼミ", "日付をまたぐ予定"].sort());
  expect(state.maxActive()).toBe(3);
  expect([...state.cache.keys()]).toEqual(await Promise.all(state.inputs().map(sha256Hex)));
  const saved = state.sent("fm_query_embeddings").filter(([, init]) => init.method === "POST");
  expect(saved.flatMap(([, init]) => savedQuery.array().parse(read(init))).map(row => row.embedding.slice(0, 2)))
    .toEqual([[0.6, 0.8], [0.6, 0.8], [0.6, 0.8]]);
  const { selected } = await state.start([...events, event("追加の予定")]);
  expect(selected).toHaveLength(24);
  expect(state.inputs()).toEqual([...first, "追加の予定"]);
  await state.start(events);
  expect(state.inputs()).toHaveLength(4);
  expect(state.sent("fm_search_call_memories")).toHaveLength(3);
  for (const [url, init] of state.sent("fm_query_embeddings")) {
    expect(url.searchParams.get("select")).toBe("id,text_hash");
    if (init.method === "PATCH") {
      expect(url.searchParams.get("model")).toBe("eq." + model);
      expect(z.strictObject({ used_at: z.iso.datetime() }).safeParse(read(init)).success).toBe(true);
    } else {
      expect(url.searchParams.get("on_conflict")).toBe("user_id,text_hash,model");
    }
    expect(url.href + JSON.stringify(read(init))).not.toMatch(/ゼミ|予定|資料/u);
  }
});

it("着手を約束したタスクを先頭に、重複や対象外の文を数えず8件まで送る", async () => {
  const state = fixture({ tasks: [{ ...task("別の課題"), planned_at: null }, task("約束した課題")] });
  const events = Array.from({ length: 10 }, (_, i) => event("発表" + String(i)));
  await state.start([event("通院"), event("約束した課題"), ...events], "nudge");
  expect(state.inputs()).toEqual(["約束した課題", ...events.slice(0, 7).map(item => item.title)]);
  expect(state.maxActive()).toBe(8);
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
  expect(parallel).toBe(true);
  expect(selected).toEqual(factLines([...matches.slice(0, 1), ...facts.slice(0, 8)]));
});

it.each([
  { reply: () => new Response(null, { status: 429 }) }, { reply: () => new Response(null, { status: 403 }) },
  { reply: () => Response.json({}) }, { cacheStatus: 500 }, { search: () => Response.json([]) },
  { search: () => Response.json({}, { status: 503 }) }, { search: () => Response.json([short]) },
])("外部または DB の失敗・検索結果なしでは201のまま直近40件を渡す %#", async options => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture(options);
  expect((await state.start()).selected).toEqual(factLines(facts.slice(0, 40)));
  if (options.reply) {
    expect(state.inputs()).toEqual(["ゼミ"]);
    expect(state.sent("fm_search_call_memories")).toHaveLength(0);
  }
});

it("応答が完了しなくても共有の1秒で打ち切り、検索をせず通話を始める", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const state = fixture({ reply: init => new Response(new ReadableStream({
    start(controller) {
      init.signal?.addEventListener("abort", () => { controller.error(new Error("timeout")); });
    },
  })) });
  const { selected } = await state.start();
  expect(selected).toEqual(factLines(facts.slice(0, 40)));
  expect(state.sent("embeddings")[0]?.[1].signal?.aborted).toBe(true);
  expect(state.sent("fm_search_call_memories")).toHaveLength(0);
});

it("検索 RPC が期限後に返した結果も通話には使わない", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => ms === 1000 ? deadline.signal : new AbortController().signal);
  const state = fixture({ search: () => {
    deadline.abort();
    return Response.json(matches);
  } });
  expect((await state.start()).selected).toEqual(factLines(facts.slice(0, 40)));
  expect(state.sent("fm_search_call_memories")[0]?.[1].signal).toBe(deadline.signal);
});
