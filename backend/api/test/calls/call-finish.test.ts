import { Hono } from "hono";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../../src/auth";
import type { CallOffer } from "../../src/calls/call-offers";
import { callRule } from "../../src/calls/call-rule-proposal";
import { Db } from "../../src/db";
import type { Env } from "../../src/env";
import { HttpError } from "../../src/http";
import { callItemRow, callRow } from "../../src/models";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { callReview } from "../../src/routes/call-review";
import { calls } from "../../src/routes/calls";
import { fakeScheduler } from "./scheduling/fake-scheduler";
import { apns, DAY, env as ringEnv, rules, schedulerWithQuestion, start, token } from "./scheduling/ring-support";

const callId = "c5568d62-4833-419e-a707-620ea8b937d6";
const itemId = "0f519a02-efaf-4c0e-be11-5fd1e894b178";
const scheduler = fakeScheduler();
const env = {
  CALL_SCHEDULER: scheduler.CALL_SCHEDULER, OPENAI_API_KEY: "k", OPENAI_MODEL: "m", ELEVENLABS_API_KEY: "k", ELEVENLABS_AGENT_ID: "agent_1", TIME_ZONE: "Asia/Tokyo" } as unknown as Env;
const applyRpc = "rpc/fm_apply_call_review";

interface Sent { method: string; table: string; query: string; body: unknown }
interface Failure { method: string; table: string; nth: number }
interface FakeOptions {
  failures?: Failure[];
  openTasks?: (string | ReturnType<typeof openTask>)[];
  weights?: object[];
  long?: object[];
  consent?: string | null;
  eveningMinutes?: number | null;
}
interface StoredItem { id: string; accepted: boolean | null; item_group?: string; detail?: Record<string, unknown> }

const applyArgs = z.object({
  p_call_id: z.string(),
  p_item_ids: z.string().array(),
  p_tasks: z.object({
    item_id: z.string(), id: z.string(), title: z.string(), category: z.string().nullable(), due_at: z.string().nullable(),
    planned_at: z.string().nullable(), goal: z.string(), kind: z.string().nullable(), quantity: z.number().nullable(),
  }).array(),
  p_steps: z.object({ task_id: z.string(), title: z.string(), minutes: z.number(), position: z.number() }).array(),
  p_plans: z.object({
    item_id: z.string(), task_id: z.string().nullable(), task_title: z.string().nullable(), due_at: z.string().nullable(), planned_at: z.string().nullable(),
  }).array(),
  p_memories: z.object({
    item_id: z.string(), kind: z.string(), body: z.string(), expires_at: z.string().nullable(), category: z.string().nullable(),
  }).array(),
  p_weights: z.object({ item_id: z.string(), kind: z.string(), phase_key: z.string(), multiplier: z.number(), skip: z.boolean() }).array(),
  p_category_colors: z.string().array(),
  p_end_call: z.boolean(),
});

function applyCalls(sent: Sent[]) {
  return sent.filter((call) => call.table === applyRpc).map((call) => applyArgs.parse(call.body));
}

function applyItems(storedItems: StoredItem[], body: unknown, endCall: () => void): number | null {
  const args = applyArgs.parse(body);
  if (args.p_item_ids.some((id) => !storedItems.some((item) => item.id === id))) return null;
  const claim = storedItems.filter((item) => args.p_item_ids.includes(item.id) && item.accepted !== true);
  const described = claim.every((item) => {
    const entries: { item_id: string }[] = item.item_group === "task" ? args.p_tasks : [...args.p_memories, ...args.p_weights];
    const expected = item.item_group === "plan" || (item.item_group === "memory" && (item.detail?.callRule || item.detail?.memoryChange)) ? 0 : 1;
    return entries.filter((entry) => entry.item_id === item.id).length === expected;
  });
  if (!described) return null;
  for (const item of claim) item.accepted = true;
  for (const item of storedItems) item.accepted ??= false;
  if (args.p_end_call) endCall();
  return storedItems.filter((item) => args.p_item_ids.includes(item.id) && item.accepted === true).length;
}

function matchesAccepted(value: boolean | null, filter: string | null): boolean {
  switch (filter) {
    case null: return true;
    case "is.null": return value === null;
    case "not.is.null": return value !== null;
    case "is.true": return value === true;
    case "not.is.true": return value !== true;
    default: throw new Error(`accepted=${filter} はこの偽の PostgREST では扱わない`);
  }
}

function matchesId(id: string, filter: string | null): boolean {
  if (!filter) return true;
  if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(id);
  return filter === `eq.${id}`;
}

function openTask(title: string, dueAt: string | null = null, plannedAt: string | null = null) {
  return {
    id: crypto.randomUUID(), category_id: null, title, goal: "", due_at: dueAt, planned_at: plannedAt, load: "normal", status: "open", source: "manual",
    created_at: "2026-12-07T00:00:00Z", completed_at: null, decompose_failed: false, fm_task_steps: [],
  };
}

function fakePostgrest(
  call: { ended_at: string | null; summary: string; kind?: string; started_at?: string; offers?: CallOffer[] } | null,
  storedItems: StoredItem[] = [],
  { failures = [], openTasks = [], weights = [], long = [], consent, eveningMinutes = null }: FakeOptions = {},
) {
  const sent: Sent[] = [];
  const counts = new Map<string, number>();
  const row = call && { id: callId, kind: "manual", conversation_id: null, started_at: "2026-12-08T00:19:15Z", ...call };
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname, search, searchParams } = new URL(url);
    const table = pathname.replace("/rest/v1/", "");
    const method = init.method ?? "GET";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method, table, query: search, body });
    const count = (counts.get(`${method} ${table}`) ?? 0) + 1;
    counts.set(`${method} ${table}`, count);
    if (failures.some((failure) => failure.method === method && failure.table === table && failure.nth === count)) {
      return Promise.resolve(Response.json({}, { status: 500 }));
    }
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
      const items = storedItems.filter((item) => matchesId(item.id, searchParams.get("id"))
        && matchesAccepted(item.accepted, searchParams.get("accepted")));
      if (method === "DELETE") {
        storedItems = storedItems.filter((item) => !items.includes(item));
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (method === "PATCH") items.forEach((item) => Object.assign(item, body));
      return Promise.resolve(Response.json(items));
    }
    if (table === "rpc/fm_save_ingestion") return Promise.resolve(Response.json(true));
    if (table === applyRpc) {
      return Promise.resolve(Response.json(applyItems(storedItems, body, () => {
        if (row && row.ended_at === null) row.ended_at = new Date(Date.now()).toISOString();
      })));
    }
    if (table === "fm_task_kind_weights") return Promise.resolve(Response.json(weights));
    if (table === "fm_profiles") return Promise.resolve(Response.json([{
      user_id: crypto.randomUUID(), display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 465,
      morning_call_auto: true, morning_call_minutes: 480, evening_call_minutes: eveningMinutes, evening_call_auto: true,
      metric_sources: {}, onboarded_at: null,
      ai_consent_version: consent, ai_consent_at: consent ? "2026-12-14T00:00:00Z" : null,
    }]));
    if (table === "fm_memories" && searchParams.get("kind") === "eq.long") {
      if (searchParams.has("confirmed_at")) return Promise.resolve(Response.json(long));
      const preferences = searchParams.has("context_kind");
      return Promise.resolve(Response.json(long.filter(row =>
        ("context_kind" in row && ["place", "time", "way"].includes(String(row.context_kind))) === preferences)));
    }
    if (table === "fm_tasks" && method === "GET") return Promise.resolve(Response.json(openTasks.map(t => typeof t === "string" ? openTask(t) : t)));
    return Promise.resolve(Response.json([]));
  });
  return { db, sent };
}

function reviewApp(db: Db) {
  return new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("db", db);
      c.set("user", { userId: "user-1", accessToken: "" });
      await next();
    })
    .route("/", calls).route("/", callReview)
    .onError((error, c) => (error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.json({ error: "internal_error" }, 500)));
}

function postCall(db: Db, action: "finish" | "apply", body: object, key?: string, supported = key !== undefined, extra = "") {
  return reviewApp(db).request(`/calls/${callId}/${action}${supported ? "?supportsMemoryChanges=true&supportsActionProgress=true" + extra : ""}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, { ...env, ANTHROPIC_API_KEY: key });
}

function finish(db: Db, body: object) {
  return postCall(db, "finish", body);
}

const extracted = {
  summary: "今日は18時から水理学",
  items: [{
    group: "task", title: "水理学の課題を解く", actionCount: null, kind: null, quantity: null, weight: null, callRule: null, placementRule: null, restMinutes: null,
    oneOff: null, reasonLine: null, dueAt: null, startAt: null, category: "授業", goal: null, taskId: null, notedIndex: null, lasting: false,
  }],
};

const voiceRequests: { method: string; url: string }[] = [];

function stubUpstreams(options: { conversation?: Response | Error; model?: Response | Error } = {}) {
  const asked: { system: string; user: string; schema: unknown }[] = [];
  voiceRequests.length = 0;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.includes("elevenlabs")) {
      voiceRequests.push({ method: init.method ?? "GET", url });
      if (options.conversation instanceof Error) return Promise.reject(options.conversation);
      return Promise.resolve(options.conversation ?? new Response(null, { status: 204 }));
    }
    const request = z.object({ messages: z.array(z.object({ content: z.string() })),
      response_format: z.object({ json_schema: z.object({ schema: z.unknown() }) }).optional(),
    }).parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    asked.push({ system: request.messages[0]?.content ?? "", user: request.messages[1]?.content ?? "", schema: request.response_format?.json_schema.schema });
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function progressTask() {
  const task = openTask("来週の発表");
  const node = {
    id: crypto.randomUUID(), title: "発表の原稿を書く", parent_id: null, is_action: true, position: 0, done_at: null,
    progress_percent: 0, phase_key: null, minutes: 60, minutes_source: null, demand_cognitive: null, demand_physical: null,
    demand_emotional: null, splittable: true, ai_assist: null, place: null,
  };
  return { ...task, updated_at: "2026-12-07T00:00:00Z", fm_task_nodes: [node] as const };
}

describe("通話で伝えた途中の進み具合", () => {
  it.each([
    ["。今日はここまで", "2026-12-08T00:19:15Z", "2026-12-08"],
    ["、今日はここまでにする", "2026-12-08T18:59:59Z", "2026-12-08"],
    ["\n本人: 今日はもう切り上げたい", "2026-12-08T19:00:00Z", "2026-12-09"],
    ["今日はここでおしまい", "2026-12-08T20:00:00Z", "2026-12-09"],
  ])("進捗に続く本人の休止は通話開始時の計画日にだけ提示する %#", async (suffix, started_at, pauseOn) => {
    const task = progressTask();
    const { db, sent } = fakePostgrest({ started_at, ended_at: null, summary: "" }, [], { openTasks: [task] });
    const upstreams = stubUpstreams();
    const result = await postCall(db, "finish", { transcript: "本人: 発表の原稿は半分書いた" + suffix }, undefined, true);
    expect(await result.json()).toMatchObject({ items: [{ item_group: "plan", detail: {
      taskId: task.id, actionProgress: { percent: 50, pauseOn },
    } }] });
    expect(applyCalls(sent)).toEqual([]);
    expect(upstreams).toEqual([]);
  });

  it("再取得時にも元の休止日を返し、承認しても時刻と記憶を追加しない", async () => {
    const task = progressTask();
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const upstreams = stubUpstreams();
    const response = await postCall(db, "finish", { transcript: "本人: 発表の原稿は半分書いた。今日はここまで" }, undefined, true);
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(items).toMatchObject([{ detail: { actionProgress: { percent: 50, pauseOn: "2026-12-08" } } }]);
    const again = await postCall(db, "finish", { transcript: "" }, undefined, true);
    expect(await again.json()).toMatchObject({ items });
    const applied = await postCall(db, "apply", { acceptedIds: items.map(item => item.id) }, undefined, true);
    expect(applied.status).toBe(200);
    expect(applyCalls(sent)).toMatchObject([{
      p_item_ids: items.map(item => item.id), p_tasks: [], p_plans: [], p_memories: [], p_weights: [], p_steps: [],
    }]);
    expect(upstreams).toEqual([]);
  });

  it.each([
    "", "。今日はここまで？", "。今日はここまでと言われた", "。図版は今日はここまで",
    "。今日はここまで。やっぱり続ける", "。今日はここまで。あとで続ける",
    "\nキャラクター: 今日はここまで", "\nキャラクター: 図版の話に移ろう\n本人: 今日はここまで",
    "。会場を予約する。今日はここまで",
  ])("明言した進捗だけを残し、別の話や疑問、撤回を休止にしない %#", async suffix => {
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [progressTask()] });
    const result = await postCall(db, "finish", { transcript: "本人: 発表の原稿は半分書いた" + suffix }, undefined, true);
    const body = await result.json();
    expect(body).toMatchObject({ items: [{ detail: { actionProgress: { percent: 50 } } }] });
    expect(body).not.toHaveProperty("items.0.detail.actionProgress.pauseOn");
  });

  it.each([
    ["2026-12-08T14:59:00Z", null], ["2026-12-08T19:00:00Z", null],
    [null, "2026-12-08T00:19:15Z"], [null, "2026-12-10T02:00:00Z"],
  ])("当日までの締切や指定済みの開始があれば休止候補を出さない %#", async (due_at, planned_at) => {
    const task = { ...progressTask(), planned_at, due_at };
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const upstreams = stubUpstreams();
    const result = await postCall(db, "finish", { transcript: "本人: 発表の原稿は半分書いた。今日はここまで" }, undefined, true);
    const body = await result.json();
    expect(body).toMatchObject({ items: [{ detail: { actionProgress: { percent: 50 } } }] });
    expect(body).not.toHaveProperty("items.0.detail.actionProgress.pauseOn");
    expect(upstreams).toEqual([]);
  });

  it.each([
    ["発表の原稿は半分書いたよ。", 50], ["来週の発表が５割進みました", 50],
    ["発表の原稿を２５％まで書いた", 25], ["発表の原稿は４分の３できた", 75],
    ["発表の原稿は50パーセントまで書きました。", 50],
    ["発表の原稿は半分書いた、いや、75%できた。", 75],
    ["発表の原稿は半分まで書いた。いや、75%まで書いた。", 75],
    ["発表の原稿は半分書いた\n本人: あ、違う。四分の一まで書いた", 25],
  ])("本人の明言を一度だけ提示し、承認前は進捗を変えない %#", async (speech, percent) => {
    const task = progressTask();
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const requests = stubUpstreams();
    const result = await postCall(db, "finish", { transcript: "本人: " + speech }, undefined, true);
    expect(await result.json()).toMatchObject({ items: [{ item_group: "plan", title: task.title, detail: {
      taskId: task.id, actionProgress: { actionId: task.fm_task_nodes[0].id, actionTitle: "発表の原稿を書く", previous: 0, percent },
    } }], call: { summary: "" } });
    expect(requests).toEqual([]);
    expect(applyCalls(sent)).toEqual([]);
  });

  it.each([
    "キャラクター: 発表の原稿は半分書いた？\n本人: まあね",
    "本人: 発表の原稿は半分書きたい", "本人: 発表の原稿は半分書けたらいいな",
    "本人: 発表の原稿は半分書いた？", "本人: 発表の原稿は半分書いたと思う",
    "本人: 発表の原稿は半分も書いていない", "本人: 友達が発表の原稿を半分書いた", "本人: 発表の原稿は半分書いたけど違った",
    "本人: 発表の原稿を半分書いた\n本人: いや、取り消して", "本人: 発表の原稿は半分書いた\n本人: やっぱり3割",
    "本人: 発表の原稿は半分書いた。今のは忘れて", "本人: 発表の原稿は半分書いた。冗談だよ",
    "本人: 発表の原稿は半分書いた。あれは別のタスクの話", "本人: 発表の原稿は半分書いた。まだ書いてない",
    "本人: 発表の原稿は半分書いた。あ、違う。", "本人: 発表の原稿は半分書いた。言い間違いです",
    "本人: 発表の原稿は半分書いた。やっぱり未着手", "本人: 発表の原稿は半分書いた。違う、図版が半分できた",
    "本人: 半分書いた", "本人: 発表の原稿は50分書いた", "本人: 発表の原稿は全部書いた",
  ])("対象、実績、最終意思の根拠が揃わなければ反映候補にしない %#", async transcript => {
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [progressTask()] });
    const result = await postCall(db, "finish", { transcript }, undefined, true);
    expect(await result.json()).toMatchObject({ items: [] });
  });

  it.each(["旧版", "同名", "前進なし", "完了済み", "複数の一歩"] as const)("誤って別の作業を更新しない %s", async variant => {
    const task = progressTask();
    const first = task.fm_task_nodes[0];
    const actions = variant === "複数の一歩" ? [first, { ...first, id: crypto.randomUUID(), title: "図を描く" }]
      : [{ ...first, progress_percent: variant === "前進なし" ? 50 : 0, done_at: variant === "完了済み" ? task.updated_at : null }];
    const tasks = [{ ...task, fm_task_nodes: actions }];
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: variant === "同名" ? [...tasks, progressTask()] : tasks });
    const result = await postCall(db, "finish", { transcript: "本人: 来週の発表は半分できた" }, undefined, variant !== "旧版");
    expect(await result.json()).toMatchObject({ items: [] });
  });

  it("通話中の同じメモは新規作業にせず、追加の抽出にも送らない", async () => {
    const task = progressTask();
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const upstreams = stubUpstreams();
    const result = await postCall(db, "finish", {
      transcript: "本人: 発表の原稿は半分書いた",
      noted: [{ group: "task", title: "発表の原稿を書く" }, { group: "memory", title: "発表の原稿は半分書いた" }],
    }, undefined, true);
    expect(await result.json()).toMatchObject({ items: [
      { item_group: "plan", detail: { actionProgress: { percent: 50 } } },
    ] });
    expect(upstreams).toEqual([]);
  });

  it("別の依頼があっても途中の記録を新規タスクや確定した記憶として残さない", async () => {
    const task = progressTask();
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const model = { ...extracted, items: [
      { ...extracted.items[0], title: "会場を予約", startAt: null, dueAt: null },
      { ...extracted.items[0], title: "発表の原稿を書く" },
      { ...extracted.items[0], title: "発表の原稿は半分書いた", group: "memory" },
    ] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(model) } }] }) });
    const result = await postCall(db, "finish", { transcript: "本人: 発表の原稿は半分書いた。あと、会場を予約しなきゃ" }, undefined, true);
    expect(await result.json()).toMatchObject({ call: { summary: "" }, items: [
      { item_group: "task", title: "会場を予約" }, { item_group: "plan", detail: { actionProgress: { percent: 50 } } },
    ] });
  });
});

describe("AI が出した案への合意", () => {
  const at = "2026-12-08T10:00:00+09:00";
  const offerFor = (task: { id?: string; title: string }): CallOffer =>
    ({ id: "brief-1", taskId: task.id, title: task.title, startAt: at, minutes: 60, spoken: "10時から60分", source: "brief" });
  const model = (items: object[], summary = "") =>
    ({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary, items }) } }] }) });

  it("本人が「うん」とだけ答えた開始を読み取りも飛ばさずに確認に出し、反映で planned_at に入れる", async () => {
    const task = openTask("考察");
    const asked = stubUpstreams(model([]));
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "キャラクター: 10時から考察60分。それでいこか？\n本人: うん" });
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(items).toMatchObject([{ item_group: "plan", title: "考察", accepted: null, detail: { taskId: task.id, startAt: at, dueAt: null } }]);
    expect(items[0]?.detail).not.toHaveProperty("needsConfirmation");
    expect(asked).toHaveLength(1);
    await postCall(db, "apply", { acceptedIds: items.map(item => item.id) });
    expect(applyCalls(sent)[0]).toMatchObject({ p_tasks: [], p_plans: [{ task_id: task.id, planned_at: at, due_at: null }] });
  });

  it("迷った開始は、最初は切にする印を付けて出す", async () => {
    const task = openTask("考察");
    stubUpstreams(model([]));
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "キャラクター: 10時から考察60分。それでいこか？\n本人: うーん" });
    expect(await response.json()).toMatchObject({ items: [{ detail: { taskId: task.id, startAt: at, needsConfirmation: true } }] });
  });

  it.each([
    ["提案でない問い", "キャラクター: 考察はもう始めとる？\n本人: うん"],
    ["案に無い時刻", "キャラクター: 11時から考察でどう？\n本人: うん"],
    ["2行に割れた取り消し", "キャラクター: 10時から考察でどう？\n本人: うん\n本人: でも無理"],
  ])("%sへの返事では、モデルが日時を付けても開始にしない", async (_, transcript) => {
    const task = openTask("考察");
    stubUpstreams(model([{ ...extracted.items[0], group: "plan", taskId: task.id, title: task.title, startAt: at }]));
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript });
    expect(await response.json()).toMatchObject({ items: [] });
  });

  it("同じ作業の締切の変更と、合意した開始を1件にまとめる", async () => {
    const task = openTask("考察");
    const dueAt = "2026-12-09T18:00:00+09:00";
    stubUpstreams(model([{ ...extracted.items[0], group: "plan", taskId: task.id, title: task.title, dueAt }]));
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "キャラクター: 10時から考察でどう？\n本人: うん。考察の締切は明日18時" });
    expect(await response.json()).toMatchObject({ items: [{ detail: { taskId: task.id, startAt: at, dueAt } }] });
  });

  it("迷った開始は、本人が言った締切と別の項目にする", async () => {
    const task = openTask("考察");
    const dueAt = "2026-12-09T18:00:00+09:00";
    stubUpstreams(model([{ ...extracted.items[0], group: "plan", taskId: task.id, title: task.title, dueAt }]));
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "キャラクター: 10時から考察でどう？\n本人: うーん\nキャラクター: 締切はいつ？\n本人: 考察の締切は明日18時" });
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(items).toMatchObject([
      { detail: { taskId: task.id, startAt: null, dueAt } }, { detail: { taskId: task.id, startAt: at, dueAt: null, needsConfirmation: true } },
    ]);
    expect(items[0]?.detail).not.toHaveProperty("needsConfirmation");
  });

  it("もう同じ時刻に決めてある開始は、もう一度出さない", async () => {
    const task = openTask("考察", null, at);
    stubUpstreams(model([]));
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "キャラクター: 10時から考察60分。それでいこか？\n本人: うん" });
    expect(await response.json()).toMatchObject({ items: [] });
  });

  it("読み取りに失敗しても合意は残り、やり直せる", async () => {
    const task = openTask("考察");
    stubUpstreams({ model: new Response(null, { status: 429 }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor(task)] }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "キャラクター: 10時から考察60分。それでいこか？\n本人: うん" });
    expect(await response.json()).toMatchObject({ degraded: true, call: { ended_at: null }, items: [{ detail: { taskId: task.id, startAt: at } }] });
  });

  it("タスクの無い案は、同じ題名の新しい用件に開始を入れる", async () => {
    stubUpstreams(model([{ ...extracted.items[0], title: "図版を作る" }]));
    const { db } = fakePostgrest({ ended_at: null, summary: "", offers: [offerFor({ title: "図版を作る" })] });
    const response = await finish(db, { transcript: "本人: 図版を作りたい\nキャラクター: 10時から図版を作る、でどう？\n本人: うん" });
    expect(await response.json()).toMatchObject({ items: [{ item_group: "task", title: "図版を作る", detail: { startAt: at } }] });
  });
});

describe("通話で決まった締切", () => {
  const none = { model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] }) };
  const run = async (transcript: string, titles: string[], model = none.model.clone()) => {
    const tasks = titles.map(title => openTask(title));
    const asked = stubUpstreams({ model });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: tasks });
    const response = await finish(db, { transcript });
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    return { db, sent, asked, tasks, items, dues: items.map(item => [item.title, item.detail.dueAt]) };
  };

  it("聞いた締切への短い返事を、読み取りが落としても聞いた作業に残し、反映で due_at に入れる", async () => {
    const { db, sent, tasks, items } = await run("キャラクター: 考察の締切はいつ？\n本人: 来週の金曜", ["考察", "図版を作る"]);
    expect(items).toMatchObject([{ item_group: "plan", title: "考察", detail: { taskId: tasks[0]?.id, dueAt: "2026-12-18T23:59:00+09:00", startAt: null } }]);
    await postCall(db, "apply", { acceptedIds: items.map(item => item.id) });
    expect(applyCalls(sent)[0]?.p_plans).toMatchObject([{ task_id: tasks[0]?.id, due_at: "2026-12-18T23:59:00+09:00", planned_at: null }]);
  });

  it("AI が日付を言って確かめた締切は、はっきりした同意だけを残す", async () => {
    const stated = "キャラクター: 考察の締切、来週の金曜でええ？\n本人: ";
    const { dues, asked } = await run(stated + "うん", ["考察", "図版を作る"]);
    expect(dues).toEqual([["考察", "2026-12-18T23:59:00+09:00"]]);
    expect(asked).toHaveLength(1);
    for (const reply of ["うーん", "たぶん", "いや、違う", "うん\n本人: でも違うかも", "ありがとう"]) {
      expect((await run(stated + reply, ["考察", "図版を作る"])).items).toEqual([]);
    }
  });

  it("読み取りに失敗しても、言った締切は残る", async () => {
    const { dues } = await run("キャラクター: 考察の締切はいつ？\n本人: 月末", ["考察", "図版を作る"], new Response(null, { status: 429 }));
    expect(dues).toEqual([["考察", "2026-12-31T23:59:00+09:00"]]);
  });

  it.each(["締切は無い", "ない", "特にありません", "締め切りなしです"])("明言した「%s」を確認に出し、印は端末に渡さない", async reply => {
    const { db, sent, tasks, items } = await run("キャラクター: 考察の期限はある？\n本人: " + reply,
      ["考察", "図版を作る"], new Response(null, { status: 429 }));
    expect(items).toMatchObject([{ item_group: "plan", title: "考察（締切なし）", detail: { taskId: tasks[0]?.id, dueAt: null } }]);
    expect(items[0]?.detail).not.toHaveProperty("noDeadline");
    expect(sent.find(row => row.table === "fm_call_items" && row.method === "POST")?.body)
      .toMatchObject([{ detail: { noDeadline: { previousDueAt: null } } }]);
    expect(sent.some(row => row.table === "fm_tasks" && row.method === "PATCH")).toBe(false);
    const replay = await finish(db, { transcript: "" });
    expect(await replay.json()).toMatchObject({ items });
    const applied = await postCall(db, "apply", { acceptedIds: items.map(item => item.id) });
    expect(applied.status).toBe(200);
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: [items[0]?.id], p_plans: [] }]);
  });

  it.each(["まだ決まってない", "たぶんない", "ないと思う", "今日は時間がない", "締切なし？", "わからない", "ない、いや、まだ未定"])(
    "「%s」は締切なしの確認にしない", async reply => {
      expect((await run("キャラクター: 考察の締切はいつ？\n本人: " + reply, ["考察"])).items).toEqual([]);
    });

  it("話題の作業と別の作業への答えを分け、後で言い直した締切を使う", async () => {
    const { items } = await run(["キャラクター: 考察の締切はいつ？", "本人: 図版の締切はなし",
      "キャラクター: 考察の期限は？", "本人: ない、いや、来週の金曜"].join("\n"), ["考察", "図版"]);
    expect(items).toHaveLength(2);
    expect(items.find(row => row.title === "図版（締切なし）")?.detail.dueAt).toBeNull();
    expect(items.find(row => row.title === "考察")?.detail.dueAt).toBe("2026-12-18T23:59:00+09:00");
  });

  it("同名や複数の作業への短い返事と、締切を聞いていない返事には印を付けない", async () => {
    expect((await run("キャラクター: 図版の期限は？\n本人: ない", ["図版", "図版"])).items).toEqual([]);
    expect((await run("キャラクター: 考察と図版の期限は？\n本人: ない", ["考察", "図版"])).items).toEqual([]);
    expect((await run("キャラクター: 考察で困ることはある？\n本人: ない", ["考察"])).items).toEqual([]);
  });
});

describe("候補の採否と、通話で話した小さい一歩", () => {
  const started_at = "2026-12-08T00:19:15Z";
  const extra = "&supportsTaskDecisions=true";
  const candidate = (title: string, dueAt: string | null = null) => ({ ...openTask(title, dueAt), status: "inbox", source: "mcp" });
  const work = (changes: object) => ({ taskId: null, title: "", done: null, steps: [], project: null, lines: [], ...changes });
  const reviewed = z.object({ items: callItemRow.array() });

  async function run({ transcript, tasks, items = [], works = [], supported = true, fail = false, noted = [] }: {
    transcript: string; tasks: ReturnType<typeof openTask>[]; items?: object[]; works?: object[]; supported?: boolean; fail?: boolean;
    noted?: object[];
  }) {
    const asked = stubUpstreams({ model: fail ? new Response(null, { status: 429 })
      : Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items, works }) } }] }) });
    const { db, sent } = fakePostgrest({ kind: "intake", ended_at: null, summary: "", started_at }, [], { openTasks: tasks, consent: AI_CONSENT_VERSION });
    const response = await postCall(db, "finish", { transcript, noted }, "", true, supported ? extra : "");
    expect(response.status).toBe(200);
    return { db, sent, asked, items: reviewed.parse(await response.json()).items };
  }

  it("引き受けた候補、見送った候補、話に出なかった候補を分け、引き受けた候補に締切・プロジェクト・一歩を入れる", async () => {
    const tasks = [candidate("有機化学レポート"), candidate("英語スライド"), candidate("名簿の確認")];
    const { db, sent, items } = await run({
      tasks,
      transcript: ["キャラクター: 有機化学レポートが候補にあるよ。これ、自分の用件で合うとる？", "本人: うん、夏の実習のやつ", "キャラクター: 締切はいつ？", "本人: 来週の金曜",
        "キャラクター: 最初の一歩は、見出しを3つ書くでどう？", "本人: うん", "キャラクター: 英語スライドは自分の用件で合うとる？", "本人: それはもう終わった"].join("\n"),
      works: [work({ taskId: tasks[0]?.id, title: "有機化学レポート", steps: ["見出しを3つ書く"], project: "夏の実習", lines: [1, 5] })],
    });
    expect(items).toMatchObject([
      { item_group: "plan", title: "有機化学レポート", detail: { intake: "adopt", taskId: tasks[0]?.id, dueAt: "2026-12-18T23:59:00+09:00",
        project: "夏の実習", outline: { done: null, steps: ["見出しを3つ書く"] } } },
      { item_group: "plan", title: "英語スライド", detail: { intake: "drop", taskId: tasks[1]?.id } },
    ]);
    expect(items.some(item => "needsConfirmation" in item.detail)).toBe(false);

    const ids = items.map(item => item.id);
    expect((await postCall(db, "apply", { acceptedIds: ids }, "", true)).status).toBe(409);
    const applied = await postCall(db, "apply", { acceptedIds: ids }, "", true, extra);
    expect(await applied.json()).toMatchObject({ applied: 2 });
    // 候補の行は、承認のトリガーが同じ取引で変える（supabase/tests/call_review.sql）。
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: ids, p_tasks: [], p_plans: [] }]);
    const planned = sent.filter(call => call.table === "fm_tasks" && call.method === "GET" && call.query.includes(`id=in.(${String(tasks[0]?.id)})`));
    expect(planned.length).toBeGreaterThan(0);
  });

  it("模擬会話の候補の確認を通しで読み、担当でない候補だけを見送り、締めの返事で締切を消さない", async () => {
    const tasks = [candidate("案内の掲示"), candidate("会場の予約")];
    const { items } = await run({
      tasks,
      transcript: [
        "キャラクター: 2件のプロジェクトから、候補が2件あるよ。「企画展」の「案内の掲示」は自分の用件で合うとる？", "本人: うん、それそれ。企画展の案内を掲示板に出す件、明日の正午が締切なんだ。",
        "キャラクター: 案内の掲示は、どんな状態になったら終わりなん？", "本人: 掲示板に案内を出したら終わりだよ。それで完了。",
        "キャラクター: 「読書会」の「会場の予約」も、自分の用件で合うとる？", "本人: いや、読書会の会場予約は自分の担当じゃないんだ。それは違うよ。",
        "キャラクター: 候補はここまでやよ。ほかに抱えとるもんは？", "本人: いや、ほかにはないよ。その企画展の件だけ。",
        "キャラクター: 決めたことは通話後の確認画面で見られるよ。ほかに何か手伝えることある？", "本人: ありがとう、じゃあね。",
      ].join("\n"),
      works: [work({ taskId: tasks[0]?.id, title: "案内の掲示", done: "掲示板に案内を出す", lines: [3] })],
    });
    expect(items).toMatchObject([
      { title: "案内の掲示", detail: { intake: "adopt", taskId: tasks[0]?.id, dueAt: "2026-12-09T12:00:00+09:00", outline: { done: "掲示板に案内を出す", steps: [] } } },
      { title: "会場の予約", detail: { intake: "drop", taskId: tasks[1]?.id } },
    ]);
    expect(items.some(item => "needsConfirmation" in item.detail)).toBe(false);
  });

  it("読み取りに失敗しても、採否は残る", async () => {
    const tasks = [candidate("有機化学レポート")];
    const { items } = await run({ tasks, fail: true, transcript: "キャラクター: 有機化学レポートは自分の用件で合うとる？\n本人: うん" });
    expect(items).toMatchObject([{ detail: { intake: "adopt", taskId: tasks[0]?.id } }]);
  });

  it("引き受けた候補の「締切なし」を採用とまとめ、題名を変えずに印で返す。古い版に採否を出さない", async () => {
    const task = candidate("案内の印刷", "2026-12-18T11:00:00+09:00");
    const transcript = "キャラクター: 案内の印刷は自分の用件？\n本人: うん\nキャラクター: 期限はある？\n本人: 締切はないよ";
    const { items, sent } = await run({ tasks: [task], transcript, fail: true });
    expect(items).toMatchObject([{ item_group: "plan", title: "案内の印刷",
      detail: { taskId: task.id, intake: "adopt", dueAt: null, noDeadline: true } }]);
    expect(sent.find(row => row.table === "fm_call_items" && row.method === "POST")?.body)
      .toMatchObject([{ detail: { noDeadline: { previousDueAt: task.due_at } } }]);
    expect((await run({ tasks: [task], transcript, supported: false })).items).toEqual([]);
  });

  it("「締切は無い」の印は、対応する版の終了・やり直し・あとからの確認で同じ形で返し、対応しない版には題名で伝える", async () => {
    const task = openTask("案内の印刷", "2026-12-18T11:00:00+09:00");
    const transcript = "キャラクター: 案内の印刷の期限はある？\n本人: 締切はないよ";
    for (const supported of [true, false]) {
      const { db, items } = await run({ tasks: [task, openTask("会場の予約")], transcript, supported });
      expect(items).toMatchObject([supported ? { title: task.title, detail: { taskId: task.id, dueAt: null, noDeadline: true } }
        : { title: "案内の印刷（締切なし）", detail: { taskId: task.id, dueAt: null } }]);
      expect("noDeadline" in (items[0]?.detail ?? {})).toBe(supported);
      const again = await postCall(db, "finish", { transcript: "" }, "", true, supported ? extra : "");
      expect(await again.json()).toMatchObject({ items });
      const pending = await reviewApp(db).request("/calls/pending" + (supported ? "?supportsTaskDecisions=true" : ""), {}, env);
      expect(await pending.json()).toMatchObject({ calls: [{ items }] });
      expect((await postCall(db, "apply", { acceptedIds: items.map(item => item.id) }, "", true, supported ? extra : "")).status).toBe(200);
    }
    const { items } = await run({ tasks: [task], transcript: "キャラクター: 案内の印刷の期限はある？\n本人: 来週の金曜の正午" });
    expect(items).toMatchObject([{ title: task.title, detail: { dueAt: "2026-12-18T12:00:00+09:00" } }]);
    expect(items[0]?.detail).not.toHaveProperty("noDeadline");
  });

  it("候補と同じ作業を新しいタスクにせず、返事がはっきりしなければ最初は切で出す", async () => {
    const tasks = [candidate("有機化学レポート")];
    const { items } = await run({ tasks, transcript: "本人: 有機化学レポートのことも考えとる", items: [{ ...extracted.items[0], title: "有機化学レポート" }],
      noted: [{ group: "task", title: "有機化学レポート" }] });
    expect(items).toMatchObject([{ item_group: "plan", detail: { intake: "adopt", taskId: tasks[0]?.id, needsConfirmation: true } }]);
  });

  it("既存のタスクで話した一歩は、そのタスクへの手順の案になり、反映で前提として分解に渡す", async () => {
    const task = { ...openTask("学会の発表準備"), updated_at: "2026-12-07T00:00:00Z", fm_task_nodes: [] };
    const { db, sent, items } = await run({
      tasks: [task], transcript: "キャラクター: 学会の発表準備は、どうなったら終わり？\n本人: 先生に通しで見せられたら\nキャラクター: 最初の一歩は？\n本人: 見出しを書き出す",
      works: [work({ taskId: task.id, title: task.title, done: "先生に通しで見せられる", steps: ["見出しを書き出す", "会場を予約する"], lines: [1, 3] })],
    });
    expect(items).toMatchObject([{ item_group: "plan", title: task.title,
      detail: { taskId: task.id, outline: { done: "先生に通しで見せられる", steps: ["見出しを書き出す"] }, startAt: null, dueAt: null } }]);
    const asked = stubUpstreams({ model: new Response(null, { status: 429 }) });
    const applied = await postCall(db, "apply", { acceptedIds: items.map(item => item.id) }, "", true, extra);
    expect(applied.status).toBe(200);
    expect(applyCalls(sent)).toMatchObject([{ p_tasks: [], p_steps: [], p_plans: [] }]);
    expect(asked[0]?.user).toContain("終わりの形は「先生に通しで見せられる」");
    expect(asked[0]?.user).toContain("最初の一歩は「見出しを書き出す」");
    // 分解に失敗しても、話したことは前提としてタスクに残る。
    expect(sent.find(call => call.table === "fm_tasks" && call.method === "PATCH")?.body).toMatchObject({
      decompose_failed: true, brief: { assumptions: ["終わりの形は「先生に通しで見せられる」", "最初の一歩は「見出しを書き出す」"] },
    });
  });

  it("迷った一歩は最初は切で出し、断った一歩は出さない", async () => {
    const task = openTask("学会の発表準備");
    const transcript = (reply: string) => "キャラクター: 学会の発表準備は、見出しを3つ書くところからでどう？\n本人: " + reply;
    const works = [work({ taskId: task.id, title: task.title, steps: ["見出しを3つ書く"], lines: [1] })];
    expect((await run({ tasks: [task], transcript: transcript("うーん、できたらな"), works })).items)
      .toMatchObject([{ detail: { taskId: task.id, needsConfirmation: true, outline: { steps: ["見出しを3つ書く"] } } }]);
    expect((await run({ tasks: [task], transcript: transcript("それは無理やな"), works })).items).toEqual([]);
  });

  it("既存の作業の小さい一歩に「うん」とだけ答えた通話も読み、同意した一歩だけを残す", async () => {
    const task = openTask("学会の発表準備");
    const transcript = "キャラクター: 学会の発表準備、最初の一歩は、見出しを3つ書くでどう？\n本人: うん";
    const works = [work({ taskId: task.id, title: task.title, steps: ["見出しを3つ書く"], lines: [1] })];
    const { items } = await run({ tasks: [task], transcript, works, items: [{ ...extracted.items[0], title: "会場を予約する" }] });
    expect(items).toMatchObject([{ item_group: "plan", title: task.title, detail: { taskId: task.id, outline: { done: null, steps: ["見出しを3つ書く"] } } }]);
    expect(items).toHaveLength(1);
    expect(items[0]?.detail).not.toHaveProperty("needsConfirmation");
  });

  it.each([
    ["キャラクター: 学会の発表準備、最初の一歩は、見出しを3つ書くでどう？", "ありがとう"],
    ["キャラクター: 学会の発表準備、大変やな。", "うん"],
    ["キャラクター: 学会の発表準備、応援しとるよ。ほかに手伝えることある？", "うん"],
    ["キャラクター: 最初の一歩は、見出しを3つ書くでどう？", "うん"],
  ])("一歩の案への同意が無い短い返事の通話は、読み取らずに閉じる %s %s", async (asked, reply) => {
    const { asked: requests, items } = await run({ tasks: [openTask("学会の発表準備")], transcript: asked + "\n本人: " + reply });
    expect([requests, items]).toEqual([[], []]);
  });

  it("同じ成果物に向かう細かい用件は、1件のタスクとその手順にまとめ、プロジェクトを入れる", async () => {
    const { db, sent, items } = await run({
      tasks: [], transcript: "本人: 秋の展示のパネルを作りたい\n本人: 写真を選ぶのと、説明文を書くのがある",
      items: [{ ...extracted.items[0], title: "展示のパネルを作る" }],
      works: [work({ title: "展示のパネルを作る", steps: ["写真を選ぶ", "説明文を書く"], project: "秋の展示", lines: [0, 1] })],
      noted: [{ group: "task", title: "写真を選ぶ" }, { group: "task", title: "説明文を書く" }],
    });
    expect(items).toMatchObject([{ item_group: "task", title: "展示のパネルを作る", detail: { project: "秋の展示", outline: { steps: ["写真を選ぶ", "説明文を書く"] } } }]);
    await postCall(db, "apply", { acceptedIds: items.map(item => item.id) }, "", true, extra);
    expect(applyCalls(sent)[0]?.p_tasks).toMatchObject([{ id: items[0]?.id, item_id: items[0]?.id, title: "展示のパネルを作る" }]);
  });

  it("採否を知らない版には今の形で答え、候補の話を別のタスクの締切にしない", async () => {
    const tasks = [candidate("有機化学レポート"), openTask("化学レポート")];
    const { items, asked } = await run({ tasks, supported: false,
      transcript: "キャラクター: 有機化学レポートは自分の用件で合うとる？\n本人: うん\nキャラクター: 有機化学レポートの締切はいつ？\n本人: 来週の金曜" });
    expect(items).toEqual([]);
    expect(asked[0]?.system).not.toContain("works");
    expect(z.object({ properties: z.record(z.string(), z.unknown()) }).parse(asked[0]?.schema).properties).not.toHaveProperty("works");
  });
});

describe("AI が背景として口にしたこと", () => {
  const transcript = ["キャラクター: 会計係もしとって、午後は展示会の打ち合わせがあるんやったね。パネルはどう？", "本人: パネルの写真を選ぶのに時間がかかっとる。朝は苦手なんよ"].join("\n");
  const memory = (title: string) => ({ ...extracted.items[0], group: "memory", title, category: null });
  const finished = z.object({ call: callRow, items: callItemRow.array() });
  const run = async (summary: string, items: object[] = [], noted: object[] = []) => {
    const asked = stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary, items }) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const { call, items: rows } = finished.parse(await (await finish(db, { transcript, noted })).json());
    return { asked, sent, summary: call.summary, titles: rows.map(row => row.title) };
  };

  it("本人が話していない文を要約に残さず、話した文は残す", async () => {
    const { summary, asked, sent } = await run("パネルの写真を選ぶのに時間がかかっている。会計係の仕事がある。展示会の打ち合わせに出る。");
    expect(summary).toBe("パネルの写真を選ぶのに時間がかかっている。");
    expect(asked[0]?.system).toContain("相手だけが背景として話した");
    expect(sent.filter(call => call.table !== "fm_calls" || call.method !== "GET").map(call => JSON.stringify(call.body)).join()).not.toMatch(/会計係|展示会/u);
  });

  it("背景だけの要約は保存せず、承認した項目から作る", async () => {
    expect((await run("会計係をしている。")).summary).toBe("");
  });

  it("短い記憶も長い記憶も、通話中のメモも、本人の話で裏が取れたものだけを確認に出す", async () => {
    const { titles, sent } = await run("", [memory("会計係をしている"), { ...memory("展示会の打ち合わせがある"), lasting: true }, memory("朝は苦手")],
      [{ group: "memory", title: "会計係の仕事がある" }]);
    expect(titles).toEqual(["朝は苦手"]);
    expect(sent.map(call => JSON.stringify(call.body)).join()).not.toMatch(/会計係|展示会/u);
  });
});

describe.each([false, true])("同じ題名の通話メモ（文字起こしあり = %s）", withTranscript => {
  const title = "図版を作る";
  const dueAt = "2026-12-15T09:00:00.000Z";
  const correction = "本人: 図版を作る。締切は12月14日。やっぱり締切は12月15日18時";
  const deadlines = [{ group: "task", title, dueAt: "2026-12-14" }, { group: "task", title, dueAt: "2026-12-15 18:00" }];

  async function review(noted: object[], speech: string, openTasks: FakeOptions["openTasks"] = [], item?: object) {
    if (!item) vi.spyOn(console, "error").mockImplementation(() => undefined);
    const model = item ? Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [item] }) } }] })
      : new Response(null, { status: 429 });
    stubUpstreams({ model });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks });
    const response = await finish(db, { noted, transcript: withTranscript ? speech : "" });
    expect(response.status).toBe(200);
    const { items, degraded } = z.object({ items: callItemRow.array(), degraded: z.boolean().default(false) }).parse(await response.json());
    expect(degraded).toBe(!item);
    return { items, db, sent };
  }

  it.each(["訂正", "訂正後の再送"])("言い直した締切を残し、同じ締切の再送で行を増やさない（%s）", async mode => {
    const noted = mode === "訂正" ? deadlines : [...deadlines, { group: "task", title, dueAt }];
    const { items } = await review(noted, correction);
    expect(items.map(row => row.detail.dueAt)).toEqual(withTranscript ? [dueAt] : ["2026-12-14T14:59:00.000Z", dueAt]);
  });

  it("開始と後から伝えた締切を同じ作業に残す", async () => {
    const { items } = await review([
      { group: "task", title, startAt: "2026-12-12 18:00" }, { group: "task", title, dueAt: "2026-12-15" },
    ], "本人: 図版を作る。12月12日18時から始める。締切は12月15日");
    expect(items).toMatchObject([{ item_group: "task", title,
      detail: { startAt: "2026-12-12T09:00:00.000Z", dueAt: "2026-12-15T14:59:00.000Z" } }]);
  });

  it("同名の月次報告書をそれぞれの締切で残す", async () => {
    const report = "月次報告書を提出する";
    const { items } = await review(["2026-12-31", "2027-01-31"].map(date => ({ group: "task", title: report, dueAt: date })),
      "本人: 月次報告書を提出する。締切は12月31日。\n本人: 月次報告書を提出する。締切は1月31日");
    expect(items).toMatchObject(["2026-12-31", "2027-01-31"].map(date =>
      ({ item_group: "task", title: report, detail: { dueAt: date + "T14:59:00.000Z" } })));
  });

  it.each(["plan", "task"])("既存の作業の締切を1件の変更として承認できる（%s）", async group => {
    const task = openTask(title);
    const { items, db, sent } = await review(deadlines.map(note => ({ ...note, group })), correction, [task]);
    expect(items).toMatchObject([{ item_group: "plan", title, detail: { taskId: task.id, taskTitle: title, dueAt } }]);
    const applied = await postCall(db, "apply", { acceptedIds: items.map(row => row.id) });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ applied: 1 });
    expect(applyCalls(sent)).toMatchObject([{ p_tasks: [], p_plans: [{ task_id: task.id, due_at: dueAt }] }]);
  });

  it("番号の付かなかった古いメモで抽出済みの締切を上書きしない", async () => {
    const { items } = await review(deadlines, correction, [], { ...extracted.items[0], title, notedIndex: 1, dueAt });
    expect(items).toMatchObject([{ title, detail: { dueAt } }]);
  });

  it.each(["新規", "既存", "古いメモのみ"])("番号の付かなかった古いメモで抽出済みの開始を上書きしない（%s）", async mode => {
    const task = mode === "既存" ? openTask(title) : undefined;
    const startAt = "2026-12-12T14:00:00+09:00";
    const group = task ? "plan" : "task";
    const noted = [{ group, title, startAt: "2026-12-12 10:00" }];
    if (mode !== "古いメモのみ") noted.push({ group, title, startAt });
    const { items } = await review(noted, "本人: 図版を作る。12月12日10時から。いや、14時から始める", task ? [task] : [],
      { ...extracted.items[0], group, title, taskId: task?.id ?? null, notedIndex: noted.length === 1 ? null : 1, startAt });
    expect(items).toMatchObject([{ title, detail: { taskId: task?.id ?? null, startAt } }]);
  });
});

describe("通話の終了処理", () => {
  it.each([
    ["図版を作る。締切は12月14日。やっぱり12月15日18時", "2026-12-15T18:00:00+09:00"],
    ["図版を作る。締切は12月14日。締切は12月15日。12月14日の締切は取り消して", "2026-12-15T14:59:00.000Z"],
    ["図版を作る。締切は12月14日か12月15日", null],
    ["図版を作る。締切は12月14日。締切は12月15日。締切は未定", null],
  ])("日付だけのメモが複数あるとき、本人が最後に確定した締切だけを残す %#", async (speech, dueAt) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model: new Response(null, { status: 429 }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const noted = ["2026-12-14", "2026-12-15"].map(date => ({ group: "task", title: "図版を作る", dueAt: date }));
    const response = await finish(db, { noted, transcript: "本人: " + speech });
    expect(await response.json()).toMatchObject({ degraded: true, items: [{ title: "図版を作る", detail: { dueAt } }] });
  });

  it.each(["今は話せない", "いや、やっぱり", "やっぱりやめる", "今のは取り消して", "…", ""])("中断・沈黙だけの通話は抽出やメモの登録をせず閉じる %#", async speech => {
    const asked = stubUpstreams();
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "キャラクター: 19時からやろか？\n本人: " + speech,
      noted: [{ group: "task", title: "下書き", startAt: "2026-12-08 19:00" }] });
    const result: unknown = await response.json();
    expect(result).toMatchObject({ call: { summary: "" }, items: [] });
    expect(result).toHaveProperty("call.ended_at", expect.any(String));
    expect(asked).toEqual([]);
    expect(applyCalls(sent)).toEqual([]);
  });

  it("案もメモも無い「うん」だけの通話は、読み取らずに閉じる", async () => {
    const asked = stubUpstreams();
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "キャラクター: 19時からやろか？\n本人: うん" });
    const result: unknown = await response.json();
    expect(result).toMatchObject({ call: { summary: "" }, items: [] });
    expect(result).toHaveProperty("call.ended_at", expect.any(String));
    expect(asked).toEqual([]);
  });

  it.each(["うん", "それで"])("短い返事だけの通話でも、通話中のメモがあれば読み取り、案に無い開始は入れない %s", async speech => {
    const asked = stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "キャラクター: 下書き、19時からやろか？\n本人: " + speech,
      noted: [{ group: "task", title: "下書き", startAt: "2026-12-08 19:00" }] });
    expect(await response.json()).toMatchObject({ items: [{ item_group: "task", title: "下書き", detail: { startAt: null, dueAt: null } }] });
    expect(asked).toHaveLength(1);
  });

  it.each([
    ["図版を作る", null, null],
    ["明日、図版を作る", null, null],
    ["図版を作る。明日の午後がいい", null, null],
    ["図版を作る。明日10時が締切", true, null],
    ["図版を作る。明日10時からやる", null, true],
    ["図版を作る。明日10時からやるかも", null, null],
    ["図版を作る。明日10時からは無理", null, null],
    ["図版を作る。明日10時からはやらない", null, null],
    ["図版を作る。明日10時が締切ではない", null, null],
    ["図版を作る。明日10時からやる。いや、やっぱり", null, null],
    ["図版を作る。明日10時からやる\n本人: いや、やっぱり", null, null],
    ["図版を作る\nキャラクター: 明日10時からにしよか？\n本人: うん", null, null],
  ] as const)("日時が未定でもタスクを受け、本人が指定した締切と開始だけを区別して残す %#", async (speech, due, start) => {
    const at = "2026-12-09T10:00:00+09:00";
    const item = { ...extracted.items[0], title: "図版を作る", dueAt: at, startAt: at, notedIndex: 0 };
    const result = { summary: "明日10時に決定", items: [item] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: " + speech, noted: [item] });
    const review = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(review.items).toMatchObject([{ title: item.title, item_group: "task", accepted: null,
      detail: { dueAt: due ? at : null, startAt: start ? at : null } }]);
    expect(review.call.summary).toBe("");
    expect(applyCalls(sent)).toEqual([]);
    await postCall(db, "apply", { acceptedIds: review.items.map(row => row.id) });
    expect(applyCalls(sent)[0]?.p_tasks).toMatchObject([{ title: item.title, due_at: due ? at : null, planned_at: start ? at : null }]);
  });

  it("締切の日だけ決まった場合は既定の締切時刻を使い、開始の指定にはしない", async () => {
    const item = { ...extracted.items[0], dueAt: "2026-12-09", startAt: "2026-12-09 23:59" };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [item] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: 水理学の課題は明日まで" });
    expect(await response.json()).toMatchObject({ items: [{ detail: { dueAt: "2026-12-09T14:59:00.000Z", startAt: null } }] });
  });

  it.each([
    ["明日10時から図版を作る\n本人: その時間は無理", null, null],
    ["明日10時から図版を作る\n本人: その時間は無理。11時からにして", "11:00", null],
    ["明日10時から図版を作る\n本人: やっぱり11時からに変更", "11:00", null],
    ["明日10時から会議があるので図版を作る", null, null],
    ["明日10時から図版を作る。締切は明日18時。開始はまだ決めない", null, "18:00"],
    ["明日10時から図版を作る。締切は明日18時。10時は無理", null, "18:00"],
    ["明日10時から図版を作る。締切は明日18時。10時は無理。11時からにして", "11:00", "18:00"],
    ["図版を作る。明日10時から18時まで", "10:00", null],
    ["明日10時から図版を作る。締切は明日18時。期限は取り消して", "10:00", null],
    ["会議が明日18時まで延びた。図版を作る", null, null],
    ["明日10時から図版を作って18時までに提出", "10:00", "18:00"],
    ["明日10時から図版を作って、18時までに提出", "10:00", "18:00"],
    ["明日10時から図版を作る。締切は18:00か19:00", "10:00", null],
    ["明日午前10時から図版を作って午後6時までに出す", "10:00", "18:00"],
    ["明日10時から図版を作る。いや、11時からにする", "11:00", null],
    ["明日10時から図版を作る。締切は明日18時。やっぱり締切はまだ決めない", "10:00", null],
    ["図版を作る。締切は明日18時。やっぱり締切は来週にしたい", null, null],
    ["図版を作る。締切は明日18時。いや、明後日かも", null, null],
  ])("本人の最後の指定と一致する日時だけを通話のメモと抽出結果から残す %#", async (speech, start, due) => {
    const at = (time: string | null) => time ? "2026-12-09T" + time + ":00+09:00" : null;
    const note = { group: "task", title: "図版を作る", startAt: at("10:00"), dueAt: at("18:00") };
    const item = { ...extracted.items[0], title: note.title, startAt: at(start), notedIndex: 0 };
    const result = { summary: "明日10時から作業", items: [item] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: " + speech, noted: [note] });
    const review = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(review.items).toMatchObject([{ title: note.title, accepted: null, detail: { startAt: at(start), dueAt: at(due) } }]);
    expect(review.call.summary).toBe("");
    expect(applyCalls(sent)).toHaveLength(0);
    await postCall(db, "apply", { acceptedIds: review.items.map(row => row.id) });
    expect(applyCalls(sent)[0]?.p_tasks).toMatchObject([{ title: note.title, planned_at: at(start), due_at: at(due) }]);
  });

  it("モデルが古い締切を返しても、本人が言い直した締切を残す", async () => {
    const item = { ...extracted.items[0], title: "図版を作る", dueAt: "2026-12-09T18:00:00+09:00" };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [item] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: 図版を作る。締切は明日18時。やっぱり締切は明後日" });
    expect(await response.json()).toMatchObject({ items: [{ detail: { dueAt: "2026-12-10T23:59:00+09:00" } }] });
  });

  it("締切の時刻を本人が指定したら、モデルが日付に丸めても明言した時刻で確認できる", async () => {
    const item = { ...extracted.items[0], title: "図版を作る", dueAt: "2026-12-09" };
    const result = { summary: "", items: [item] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: 図版を作る。締切は明日18時" });
    expect(await response.json()).toMatchObject({ items: [{ detail: { dueAt: "2026-12-09T18:00:00+09:00", startAt: null } }] });
  });

  it.each([true, false])("作業の取り消しは、抽出から消えた後もメモや要約から復元しない %#", async withNote => {
    const title = "目次を付ける";
    const result = { summary: title, items: [] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const transcript = "本人: 目次を付ける\n本人: やっぱりやめる";
    const response = await finish(db, { transcript, noted: withNote ? [{ group: "task", title }] : [] });
    expect(await response.json()).toMatchObject({ call: { summary: "" }, items: [] });
    expect(JSON.stringify(sent.filter(call => call.method !== "GET"))).not.toContain(title);
  });

  it("同じ題名の既存タスクを一言の締切から両方変更しない", async () => {
    const tasks = [openTask("表を作る"), openTask("表を作る")];
    const items = tasks.map(task => ({ ...extracted.items[0], title: task.title, group: "plan", taskId: task.id,
      dueAt: "2026-12-09T18:00:00+09:00" }));
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: tasks });
    const response = await finish(db, { transcript: "本人: 表を作る。締切は明日18時" });
    expect(await response.json()).toMatchObject({ items: [] });
  });

  it.each(["やっぱりやめる", "その作業は取り消して", "図版を作るのはやめます"])(
    "撤回した作業は抽出やメモから戻さず、先に決めた別の作業を守る %#", async cancel => {
      const items = ["原稿を書く", "図版を作る"].map(title => ({ ...extracted.items[0], title, startAt: "2026-12-09T10:00:00+09:00" }));
      const result = { summary: "図版を作る", items };
      stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
      const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
      const transcript = "本人: 明日10時から原稿を書く。図版を作る\n本人: " + cancel;
      const response = await finish(db, { transcript, noted: items });
      expect(await response.json()).toMatchObject({ call: { summary: "" }, items: [
        { title: "原稿を書く", detail: { startAt: "2026-12-09T10:00:00+09:00" } },
      ] });
      expect(JSON.stringify(sent.filter(call => call.method !== "GET"))).not.toContain("図版");
    },
  );

  it("既存タスクと同じ開始と締切をもう一度確認に出さない", async () => {
    const task = openTask("下書き", "2026-12-09T09:00:00Z", "2026-12-09T01:00:00Z");
    const item = { ...extracted.items[0], title: task.title, group: "plan", taskId: task.id, dueAt: "2026-12-09 18:00", startAt: "2026-12-09 10:00" };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items: [item] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "本人: 下書きは明日10時から始める。締切は明日18時" });
    expect(await response.json()).toMatchObject({ items: [] });
  });

  it.each([
    ["明日10時から図版を作る\n本人: あと、原稿を書く", true],
    ["図版を作る。原稿を書く。明日10時から始める", false],
  ] as const)("一つの開始時刻に複数の候補があれば、本人が対象を明言したものだけを残す %#", async (speech, named) => {
    const startAt = "2026-12-09T10:00:00+09:00";
    const items = ["図版を作る", "原稿を書く"].map(title => ({ ...extracted.items[0], title, startAt }));
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: " + speech });
    expect(await response.json()).toMatchObject({ items: [
      { title: "図版を作る", detail: { startAt: named ? startAt : null } }, { title: "原稿を書く", detail: { startAt: null } },
    ] });
  });

  it("英単語が並ぶ題名も通話後の抽出に渡し、進捗を既存タスクに結び付けられるようにする", async () => {
    const task = openTask("Google Docs でレポートを書く");
    task.goal = "Google Drive で共有する";
    const asked = stubUpstreams();
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "本人: 下書きが進んだ。" });
    expect(response.status).toBe(200);
    expect(asked[0]?.system).toContain(JSON.stringify({
      id: task.id, title: task.title, dueAt: null, goal: task.goal, remainingActions: 1, nextAction: task.title,
    }));
  });

  it.each(["morning", "manual", "nudge", "checkin", "evening"])("%s の個数の合意に余裕の値・理由を混ぜない", async kind => {
    const sensitive = "余裕の目安は低め、回復の傾向を見て今日は1個にした";
    const task = openTask("見出しを決める");
    const startAt = "2026-12-08T14:00:00+09:00";
    const plan = { ...extracted.items[0], title: task.title, group: "plan", taskId: task.id, startAt, actionCount: 1 };
    const memories = [sensitive, "easeToday=true", "睡眠不足で作業を減らす", "作業は2時間くらいかかる",
      "余裕は低めで1個だけ", "schedule_band=low", "level:low"];
    const items = [plan, ...memories.map(title => ({ ...extracted.items[0], title, group: "memory" }))];
    const model = Response.json({ choices: [{ message: { content: JSON.stringify({ summary: sensitive, items }) } }] });
    const asked = stubUpstreams({ model });
    const log = vi.spyOn(console, "error");
    const { db, sent } = fakePostgrest({ kind, ended_at: null, summary: "" }, [], { openTasks: [task] });
    const response = await finish(db, { transcript: "本人: 今日は1個。14時から見出しを決める。", noted: [{ group: "memory", title: sensitive }] });
    const review = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(review.call.summary).toBe("");
    expect(review.items).toMatchObject([{ item_group: "plan", detail: { actionCount: 1, startAt, minutes: null, summaryFromApproval: true } }]);
    expect(applyCalls(sent)).toEqual([]);
    expect(asked[0]?.system).toContain('"remainingActions":1,"nextAction":"見出しを決める"');
    expect((await postCall(db, "apply", { acceptedIds: review.items.map(item => item.id) })).status).toBe(200);
    expect(applyCalls(sent)).toMatchObject([{ p_plans: [{ task_id: task.id, planned_at: startAt }], p_memories: [], p_weights: [] }]);
    const writes = sent.filter(call => call.method !== "GET");
    expect(JSON.stringify([writes, log.mock.calls])).not.toMatch(/余裕|回復|easeToday|睡眠|2時間/u);
    expect(writes.at(-1)?.body).toMatchObject({ summary: "タスクは12/08 14:00開始。" });
  });

  it("所要時間を個数・量・補正に置換せず、既存の電話・休息の時間だけ残す", async () => {
    const item = { ...extracted.items[0], minutes: 120, actionCount: 5, kind: "meeting", quantity: 120 };
    const model = Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "作業は2時間くらいかかる", items: [item] }) } }] });
    const asked = stubUpstreams({ model });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: 2時間くらいかかる" });
    const result = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(result.call.summary).toBe("");
    expect(result.items).toMatchObject([{ detail: { minutes: null, actionCount: null, quantity: null, weight: null } }]);
    const schema = z.object({ properties: z.object({ items: z.object({ items: z.object({
      properties: z.record(z.string(), z.unknown()), required: z.array(z.string()), additionalProperties: z.literal(false),
    }) }) }) }).parse(asked[0]?.schema).properties.items.items;
    expect(schema.required.sort()).toEqual(Object.keys(schema.properties).sort());
    expect(schema.properties).not.toHaveProperty("minutes");
    for (const key of ["actionCount", "restMinutes", "startAt", "callRule"]) expect(schema.properties).toHaveProperty(key);
    const counts = z.object({ anyOf: z.array(z.unknown()) });
    expect(counts.parse(schema.properties.actionCount)).toEqual(counts.parse(schema.properties.quantity));
    expect(counts.parse(schema.properties.actionCount).anyOf).toContainEqual(expect.objectContaining({ type: "integer", minimum: 1 }));
    expect(JSON.stringify(schema.properties.weight)).not.toMatch(/shorter|longer/);
    expect(JSON.stringify(sent.filter(call => call.method !== "GET"))).not.toMatch(/:120[,}]|2時間/u);
  });

  it.each([
    { speech: "2時間くらいかかる", actionCount: null, quantity: null },
    { speech: "2時間かかる。資料は12枚で、今日は２個にしよう", actionCount: 2, quantity: 12 },
    { speech: "2時間ほどかかる。行動はふたつにする", actionCount: 2, quantity: null },
    { speech: "2時間かかる。全体で12枚", actionCount: null, quantity: 12 },
    { speech: "2時間かかる。全体で十二枚、今日は二個", actionCount: 2, quantity: 12 },
    { speech: "2時間かかる。全体で12字、今日は12個", actionCount: null, quantity: null },
    { speech: "2時間かかる。全体で3枚、今日は1個", actionCount: null, quantity: null },
  ])("所要時間と一緒に明言した行動の数と量だけ残す $speech", async ({ speech, actionCount, quantity }) => {
    const item = { ...extracted.items[0], kind: "slides", quantity: 12, actionCount: 2, startAt: "2026-12-08T14:00:00+09:00" };
    const model = Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "2個を提案", items: [item] }) } }] });
    stubUpstreams({ model });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: " + speech + "。今日14時から始める" });
    const result = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(result.call.summary).toBe("");
    expect(result.items).toMatchObject([{ detail: { minutes: null, actionCount, quantity, startAt: item.startAt } }]);
  });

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
        { item_group: "task", title: "課題 A を解く", detail: { minutes: null, actionCount: null, category: "授業" } },
        { item_group: "memory", title: "昼は図書館", detail: { minutes: null, category: null, lasting: false } },
      ],
    });
  });

  it.each([
    ["消せた", new Response(null, { status: 204 })],
    ["すでに消えていた", new Response(null, { status: 404 })],
  ])("ElevenLabs から文字起こしを取りに行かず、会話を消す（%s）", async (_, conversation) => {
    const asked = stubUpstreams({ conversation });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: "conv_1", noted: [{ group: "task", title: "水理学" }], transcript: "本人: 端末の記録" });
    expect(response.status).toBe(200);
    expect(asked[0]?.user).toBe("本人: 端末の記録");
    expect(asked[0]?.system).toContain("0:task:水理学");
    expect(voiceRequests).toEqual([{ method: "DELETE", url: "https://api.elevenlabs.io/v1/convai/conversations/conv_1" }]);
  });

  it.each([
    ["500 を返した", new Response("{}", { status: 500 }), 500],
    ["接続に失敗した", new TypeError("fetch failed"), 0],
  ])("ElevenLabs の会話を消せず%sときも、通話のまとめは続け、状態だけを記録する", async (_, conversation, status) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ conversation });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: "conv_1", transcript: "本人: 水理学の課題を今日やる" });
    expect(response.status).toBe(200);
    expect(log.mock.calls).toEqual([["ElevenLabs", "conversation", status]]);
  });

  it("抽出に失敗しても、ElevenLabs の会話は消す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model: new Response("{}", { status: 429 }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { conversationId: "conv_2", transcript: "本人: 水理学" });
    expect(response.status).toBe(502);
    expect(voiceRequests.map((request) => request.method)).toEqual(["DELETE"]);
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
    expect(await applied.json()).toMatchObject({ applied: 1 });
    const [args] = applyCalls(sent);
    expect(args?.p_tasks).toMatchObject([{ title, category: null, due_at: null, goal: "" }]);
    expect(args?.p_steps).toEqual([{ task_id: args?.p_tasks[0]?.id, title, minutes: 25, position: 0 }]);
  });

  it("抽出に失敗しても、メモの締切と始める時刻をタスクに反映する（「いつでも」にしない）", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubUpstreams({ model: new Response(null, { status: 429 }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, {
      noted: [{ group: "task", title: "英語のスライドを作る", dueAt: "2026-12-15", startAt: "2026-12-12 19:00" }],
    });
    const body: { items: { id: string; detail: object }[] } = await response.json();
    expect(body.items[0]?.detail).toMatchObject({ dueAt: "2026-12-15T14:59:00.000Z", startAt: "2026-12-12T10:00:00.000Z" });
    await postCall(db, "apply", { acceptedIds: body.items.map((item) => item.id) });
    expect(applyCalls(sent)[0]?.p_tasks).toMatchObject([
      { title: "英語のスライドを作る", due_at: "2026-12-15T14:59:00.000Z", planned_at: "2026-12-12T10:00:00.000Z" },
    ]);
  });

  it("モデルがメモと同じ項目の日時を落としたら、メモの日時で補い、モデルの日時は上書きしない", async () => {
    const result = {
      summary: extracted.summary,
      items: [
        { ...extracted.items[0], title: "英語のスライドを作る", notedIndex: 0 },
        { ...extracted.items[0], title: "数学の課題", notedIndex: 1, dueAt: "2026-12-20T18:00:00+09:00" },
      ],
    };
    const asked = stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { noted: [
      { group: "task", title: "英語のスライド", dueAt: "2026-12-15 18:00", startAt: null },
      { group: "task", title: "数学", dueAt: "2026-12-14", startAt: null },
    ] });
    expect(asked[0]?.system).toContain("0:task:英語のスライド[締切 2026-12-15 18:00]");
    expect(await response.json()).toMatchObject({ items: [
      { title: "英語のスライドを作る", detail: { dueAt: "2026-12-15T09:00:00.000Z", startAt: null } },
      { title: "数学の課題", detail: { dueAt: "2026-12-20T18:00:00+09:00" } },
    ] });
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
    expect(asked[0]?.system).not.toContain(memory.title);
    expect(asked[0]?.system).toMatch(/通話中に拾ったメモ（[^）]*）: なし/);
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
  ])("全件確認済みで再抽出が $code なら、救うメモが無いので 502 を返し、何も書かずに通話を再実行できるように残す", async ({ code, noted, model }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const stored = [{ id: itemId, item_group: "task", title: "課題を提出する", accepted: false }];
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, stored);
    const asked = stubUpstreams({ model });
    const response = await finish(db, { conversationId: "conv_1", noted });
    expect(asked).toHaveLength(1);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: code });
    expect(sent.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("モデルが返した title が空や空白だけの行は落とし、残りを保存する", async () => {
    const blank = { ...extracted.items[0], title: "" };
    const spaces = { ...extracted.items[0], title: "  　 " };
    const result = { ...extracted, items: [blank, extracted.items[0], spaces] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: 水理学の課題を今日やる" });
    expect(response.status).toBe(200);
    expect(sent.find((call) => call.method === "POST" && call.table === "fm_call_items")?.body).toMatchObject([{ title: "水理学の課題を解く" }]);
  });

  it("モデルが成功したとき、group だけ違う同じ title のメモは下限に足さない", async () => {
    const result = { ...extracted, items: [{ ...extracted.items[0], group: "plan", title: "水理学の課題 2" }] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { noted: [{ group: "task", title: "水理学の課題　２" }] });
    const body: { items: { item_group: string; title: string }[] } = await response.json();
    expect(body.items.map((item) => `${item.item_group}:${item.title}`)).toEqual(["plan:水理学の課題 2"]);
  });

  it("モデルが成功したとき、既にあるタスクと同名のタスクのメモは下限に足さない", async () => {
    const result = { summary: extracted.summary, items: [] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: ["英語のスライド 2"] });
    const noted = [{ group: "task", title: "英語のスライド　２" }, { group: "memory", title: "英語のスライド 2" }];
    const response = await finish(db, { noted });
    const body: { items: { item_group: string; title: string }[] } = await response.json();
    expect(body.items.map((item) => `${item.item_group}:${item.title}`)).toEqual(["memory:英語のスライド 2"]);
  });

  it("抽出失敗時も同名のメモは残し、締切がなくても重複を作らない", async () => {
    const task = openTask("図版 A");
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const items = await saveDegradedNotes(db, [{ group: "task", title: task.title }]);
    expect(items).toMatchObject([{ item_group: "plan", title: task.title, detail: { taskId: task.id, dueAt: null } }]);
  });

  it.each([
    ["抽出が空", [], false],
    ["番号付きのメモを言い換えた task", [{ ...extracted.items[0], title: "図版の下書き", notedIndex: 0 }], false],
    ["同名の task にメモ番号がない", [{ ...extracted.items[0], title: "図版 A" }], false],
    ["開始だけの plan にメモ番号がない", [{ ...extracted.items[0], group: "plan", title: "図版 A", startAt: "2026-12-10 09:00" }], false],
    ["抽出に失敗", [], true],
  ] as const)("既存の作業と同名のメモの締切を変更案に残す（%s）", async (_, items, degraded) => {
    const task = openTask("図版 A");
    const model = degraded ? new Response(null, { status: 429 })
      : Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items }) } }] });
    const asked = stubUpstreams({ model });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: [task] });
    const response = await finish(db, { noted: [{ group: "task", title: "図版　Ａ", dueAt: "2026-12-15" }] });
    const body = z.object({ items: callItemRow.array(), degraded: z.boolean().default(false) }).parse(await response.json());
    expect(body.degraded).toBe(degraded);
    expect(body.items).toMatchObject([{ item_group: "plan", title: task.title,
      detail: { taskId: task.id, taskTitle: task.title, dueAt: "2026-12-15T14:59:00.000Z" } }]);
    expect(asked[0]?.system).toMatch(/締切だけ.*plan.*taskId.*dueAt/u);
    await postCall(db, "apply", { acceptedIds: [] });
    expect(applyCalls(sent)).toMatchObject([{ p_tasks: [], p_plans: [] }]);
  });

  it("モデルが確認済みと同じ title を返して捨てられても、group 違いのメモは残す", async () => {
    const title = "課題を出す";
    const result = { ...extracted, items: [{ ...extracted.items[0], title }] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const stored = [{ id: itemId, accepted: true, item_group: "task", title }];
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, stored);
    const response = await finish(db, { noted: [{ group: "memory", title }] });
    const body: { items: { item_group: string; title: string }[] } = await response.json();
    expect(body.items.map((item) => `${item.item_group}:${item.title}`)).toEqual([`memory:${title}`]);
  });

  it("モデルが title を言い換えた同じ内容は見分けられず、メモと2行になる（既知の限界）", async () => {
    const result = { ...extracted, items: [{ ...extracted.items[0], title: "水理学の課題を片付ける" }] };
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { noted: [{ group: "task", title: "水理学の課題を解く" }] });
    const body: { items: { title: string }[] } = await response.json();
    expect(body.items.map((item) => item.title)).toEqual(["水理学の課題を片付ける", "水理学の課題を解く"]);
  });

  it("縮退した通話は、反映すると終了扱いになり、やり直しても抽出せずに残りの項目（なし）を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const noted = [{ group: "task", title: "課題を提出する" }, { group: "memory", title: "昼は図書館" }];
    const [first] = await saveDegradedNotes(db, noted);
    assert.isDefined(first);
    const applied = await postCall(db, "apply", { acceptedIds: [first.id] });
    expect(await applied.json()).toMatchObject({ applied: 1 });

    const asked = stubUpstreams();
    const beforeRetry = sent.length;
    const response = await finish(db, { noted, transcript: "本人: 課題" });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toHaveProperty("call.ended_at", expect.any(String));
    expect(body).toMatchObject({ call: { summary: "" }, items: [] });
    expect(asked).toEqual([]);
    expect(sent.slice(beforeRetry).filter((call) => call.method !== "GET")).toEqual([]);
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

const weightRowOf = (kind: string, phase_key: string, multiplier: number, skip = false) => ({
  kind, phase_key, multiplier, skip, source: "call", updated_at: "2026-12-01T00:00:00Z",
});

describe("端末だけで確かめる作業の時間帯", () => {
  const rule = { kind: "before", startMinute: 0, endMinute: 720, weekdays: null, minutes: 30 };
  const proposed = { ...extracted.items[0], group: "memory", title: "作業を置かない", minutes: null, category: null,
    lasting: true, placementRule: { sourceLine: 1, ...rule } };
  const transcript = "キャラクター: 時間の希望は？\n本人: 午前の講義の前30分は作業ができない";
  const model = (items: object[]) => Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "午前の講義", items }) } }] });

  it("対応版の最初の応答にだけ付け、DBや要約、反映には作業の規則を混ぜない", async () => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const asked = stubUpstreams({ model: model([proposed, ...extracted.items]) });
    const input = { transcript, supportsPlacementRules: true, noted: [{ group: "memory", title: "講義の前は作業できない" }] };
    const response = await finish(db, input);
    expect(asked[0]?.user).toContain("\n1: 本人:");
    expect(asked[0]?.system).toContain("一度の拒否");
    const { call, items } = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(call.summary).toBe("");
    expect(items).toMatchObject([
      { item_group: "task", detail: { summaryFromApproval: true } },
      { item_group: "memory", title: "作業を置かない", accepted: null },
    ]);
    expect(items[1]?.detail).toEqual({ placementRule: rule });
    expect(await (await finish(db, input)).json()).toMatchObject({ items: [items[0]] });
    const acceptedIds = [items[0]?.id];
    expect((await postCall(db, "apply", { acceptedIds })).status).toBe(200);
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: acceptedIds, p_memories: [] }]);
    expect(JSON.stringify(sent)).not.toMatch(/講義|placementRule|作業を置かない/u);
  });

  it("旧版、休息だけの対応版に規則は渡さず、通常の記憶としても残さない", async () => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    stubUpstreams({ model: model([proposed, { ...proposed, placementRule: null, title: "午前の講義の前は作業できない" }]) });
    expect(await (await finish(db, { transcript, supportsLocalPlans: true })).json()).toMatchObject({ items: [], call: { summary: "" } });
    expect(JSON.stringify(sent)).not.toMatch(/講義|placementRule/u);
  });

  it("その日限りや種類の混在、範囲外を捨て、正しい別の項目を残す", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    stubUpstreams({ model: model([{ ...proposed, lasting: false }, { ...proposed, group: "task" },
      { ...proposed, callRule: { kind: "stopMorning" } }, { ...proposed, placementRule: { ...proposed.placementRule, minutes: 91 } },
      ...extracted.items]) });
    const response = await finish(db, { transcript, supportsPlacementRules: true });
    expect(await response.json()).toMatchObject({ items: [{ item_group: "task" }] });
  });

  it("配置の発言だけのとき、長期記憶の整理には渡さない", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    const asked = stubUpstreams({ model: model([{ ...proposed, placementRule: { ...proposed.placementRule, sourceLine: 0 } }]) });
    const response = await postCall(db, "finish", { transcript: transcript.split("\n")[1], supportsPlacementRules: true }, "test");
    expect(await response.json()).toMatchObject({ items: [{ detail: { placementRule: rule } }] });
    expect(asked).toHaveLength(1);
  });

  it("場所と時間帯の傾向は整理し、具体的な曜日の規則と予定前の枠、単発予定は重ねて保存しない", async () => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    const place = { action: "add", body: "朝は家では重い作業ができない", contextKind: "place",
      context: { place: "home", stance: "avoid", load: "heavy" } };
    const time = { action: "add", body: "水曜の午後は図書館なら重い作業が進む", contextKind: "time",
      context: { weekdays: [4], startMinute: 720, endMinute: 1080, stance: "suits", load: "heavy" } };
    const weekly = { kind: "weekly", weekdays: [2], startMinute: 540, endMinute: 600, minutes: null };
    const once = { ...extracted.items[0], group: "plan", title: "読書会", startAt: "2026-12-08T19:00:00+09:00",
      category: null, minutes: null, oneOff: { sourceLine: 4, endAt: null } };
    const lines = [place.body, time.body, "毎週月曜の9時から10時は作業を置かない", "午前の講義の前30分は作業ができない", "今日19時から読書会"]
      .map(line => `本人: ${line}`);
    const changes = [place, time, { ...time, body: "月曜の午前は苦手",
      context: { weekdays: [2], startMinute: 540, endMinute: 600, stance: "avoid", load: "any" } },
    { ...time, body: "講義の前は作業ができない" }, { action: "add", body: "今夜は読書会", contextKind: "fact", context: null }];
    const inputs: string[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (!url.includes("anthropic")) return Promise.resolve(model([
        { ...proposed, placementRule: { ...weekly, sourceLine: 2 } },
        { ...proposed, placementRule: { ...rule, sourceLine: 3 } }, once,
      ]));
      const request = z.object({ messages: z.tuple([z.object({ content: z.string() })]) }).parse(JSON.parse(z.string().parse(init.body)));
      inputs.push(request.messages[0].content);
      return Promise.resolve(Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }] }));
    });
    const response = await postCall(db, "finish", { transcript: lines.join("\n"), supportsPlacementRules: true, supportsOneOffPlans: true }, "test");
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(JSON.parse(inputs[0] ?? "{}")).toEqual({ transcript: lines.slice(0, 2).join("\n"), memories: [] });
    expect(items.map(item => item.title)).toEqual([place.body, time.body, "作業を置かない", "作業を置かない", once.title]);
    expect(items.map(item => item.detail)).toMatchObject([
      { memoryChange: { action: "add", contextKind: "place", context: place.context } },
      { memoryChange: { action: "add", contextKind: "time", context: time.context } },
      { placementRule: weekly }, { placementRule: rule }, { oneOff: { endAt: null } },
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/講義|読書会|月曜の午前|placementRule|oneOff/u);
    const acceptedIds = [items[1]?.id];
    expect((await postCall(db, "apply", { acceptedIds }, "test")).status).toBe(200);
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: acceptedIds, p_memories: [], p_plans: [] }]);
  });
});

describe("単発の予定を端末で確かめる", () => {
  const title = "友達とご飯";
  const startAt = "2026-12-08T19:00:00+09:00";
  const oneOff = { sourceLine: 0, endAt: null };
  const plan = { ...extracted.items[0], group: "plan", title, startAt, category: null, minutes: null, oneOff };
  const input = { transcript: "本人: 今日１９時から友達とご飯", supportsOneOffPlans: true };
  const model = (items: object[]) => Response.json({ choices: [{ message: { content: JSON.stringify({ summary: title, items }) } }] });

  it("予定名をメモ・重複した抽出・要約・再送・反映に残さず、別のタスクは残す", async () => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    const asked = stubUpstreams({ model: model([plan, plan, { ...plan, oneOff: null, group: "memory", title: `今夜は${title}` },
      ...extracted.items]) });
    const response = await postCall(db, "finish", {
      ...input, noted: [{ group: "task", title }, { group: "plan", title, startAt }],
    }, "test");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.user).toMatch(/^0: 本人:/u);
    expect(asked[0]?.system).toContain("oneOff");
    const { call, items } = z.object({ call: callRow, items: callItemRow.array() }).parse(await response.json());
    expect(call.summary).toBe("");
    expect(items).toMatchObject([{ item_group: "task", detail: { summaryFromApproval: true } }, { item_group: "plan", title }]);
    expect(items[1]?.detail).toEqual({ startAt, oneOff: { endAt: null } });
    expect(await (await finish(db, input)).json()).toMatchObject({ items: [items[0]] });
    expect((await postCall(db, "apply", { acceptedIds: [items[0]?.id] })).status).toBe(200);
    expect(JSON.stringify(sent)).not.toMatch(/友達|ご飯|oneOff|sourceLine/u);
  });

  it("明日の午後と日をまたぐ明示の終了時刻を、通話開始時の東京の暦で照合する", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const afternoon = "2026-12-09T12:00:00+09:00";
    const late = "2026-12-08T23:30:00+09:00";
    const endAt = "2026-12-09T01:00:00+09:00";
    stubUpstreams({ model: model([{ ...plan, title: "実験", startAt: afternoon },
      { ...plan, startAt: late, oneOff: { sourceLine: 1, endAt } }]) });
    const result = await finish(db, { ...input, transcript: "本人: 明日の午後は実験\n本人: 今日23時半から翌1時まで友達とご飯" });
    expect(await result.json()).toMatchObject({ items: [
      { title: "実験", detail: { startAt: afternoon, oneOff: { endAt: null } } },
      { title, detail: { startAt: late, oneOff: { endAt } } },
    ] });
  });

  it("おおよその時刻で話した予定も、言った時刻のまま確認に出す", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const endAt = "2026-12-08T21:00:00+09:00";
    stubUpstreams({ model: model([plan, { ...plan, oneOff: { sourceLine: 1, endAt } }]) });
    const about = await finish(db, { ...input, transcript: "本人: 今日19時くらいから友達とご飯に行くんだよね" });
    expect(await about.json()).toMatchObject({ items: [{ title, detail: { startAt, oneOff: { endAt: null } } }] });
    const { db: second } = fakePostgrest({ ended_at: null, summary: "" });
    stubUpstreams({ model: model([{ ...plan, oneOff: { sourceLine: 0, endAt } }]) });
    const ranged = await finish(second, { ...input, transcript: "本人: 今日19時ごろから21時くらいまで友達とご飯" });
    expect(await ranged.json()).toMatchObject({ items: [{ title, detail: { startAt, oneOff: { endAt } } }] });
  });

  it.each([
    ["終わりまで言えば今日の予定", "本人: 13時から17時はバイト", 0, "2026-12-08T13:00:00+09:00", "2026-12-08T17:00:00+09:00"],
    ["予定を聞かれた答えは開始だけでよい", "キャラクター: カレンダーに載っとらん予定、ある？\n本人: 13時からバイト", 1, "2026-12-08T13:00:00+09:00", null],
    ["聞かれた日の予定", "キャラクター: 明日の予定はどう？\n本人: えっと\n本人: 13時から17時はバイト", 2, "2026-12-09T13:00:00+09:00", "2026-12-09T17:00:00+09:00"],
    ["今日のその時刻を過ぎていれば明日", "本人: 8時から9時はバイト", 0, "2026-12-09T08:00:00+09:00", "2026-12-09T09:00:00+09:00"],
  ])("日を言わない予定も確認に出し、名前を残さない %s", async (_, transcript, sourceLine, start, endAt) => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    const asked = stubUpstreams({ model: model([{ ...plan, title: "バイト", startAt: start, oneOff: { sourceLine, endAt } }]) });
    const response = await postCall(db, "finish", { ...input, transcript, noted: [{ group: "plan", title: "バイト", startAt: start }] }, "test");
    expect(await response.json()).toMatchObject({ items: [{ title: "バイト", detail: { startAt: start, oneOff: { endAt } } }] });
    expect(JSON.stringify(sent)).not.toContain("バイト");
    expect(JSON.stringify(asked.slice(1))).not.toContain("バイト");
  });

  it.each(["本人: 13時からバイト", "本人: 平日は13時から17時までバイト", "本人: 毎週13時から17時はバイト", "本人: 13時から17時はバイトかも", "本人: 13時から17時のバイトはなくなった",
    "キャラクター: 今日と明日の予定は？\n本人: 13時から17時はバイト"])("日も終わりも無い話、くり返し、迷いは予定にしない %s", async transcript => {
    stubUpstreams({ model: model([{ ...plan, title: "バイト", startAt: "2026-12-08T13:00:00+09:00",
      oneOff: { sourceLine: transcript.split("\n").length - 1, endAt: transcript.includes("17時") ? "2026-12-08T17:00:00+09:00" : null } }]) });
    expect(await (await finish(fakePostgrest({ ended_at: null, summary: "" }).db, { ...input, transcript })).json()).toMatchObject({ items: [] });
  });

  it.each(["キャラクター: 今日19時から友達とご飯\n本人: うん", "本人: 明日19時から友達とご飯", "本人: 今日19時から読書",
    "本人: 今日19時半から友達とご飯", "本人: 今日友達とご飯", "本人: 19時から友達とご飯",
    "本人: 今日19時から友達とご飯かも", "本人: 今日19時から友達とご飯は中止", "本人: 今日19時から友達とご飯。頭痛",
    input.transcript + "\n本人: やっぱりやめた", "本人: 今日19時から20時まで友達とご飯",
    "本人: 今日19時まで友達とご飯", "本人: 今日19時以降に友達とご飯", "本人: 今日19時から友達とご飯はしない",
  ])("本人が明言した日時と題名が揃わない案や撤回を捨てる %#", async (transcript) => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    stubUpstreams({ model: model([plan]) });
    expect(await (await finish(db, { ...input, transcript })).json()).toMatchObject({ items: [] });
    expect(JSON.stringify(sent)).not.toContain(title);
  });

  it("抽出に抜けがあっても自由文の要約や未照合のメモから予定名を保存しない", async () => {
    for (const response of [model([]), new Response(null, { status: 429 })]) {
      const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
      stubUpstreams({ model: response });
      const result = await finish(db, { ...input, noted: [{ group: "plan", title, startAt }] });
      expect(await result.json()).toMatchObject({ items: [], call: { summary: "" } });
      expect(JSON.stringify(sent)).not.toContain(title);
    }
  });

  it("推測の終了、タスク・規則との混在、開始なしを落とす", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    stubUpstreams({ model: model([{ ...plan, startAt: null }, { ...plan, oneOff: { ...oneOff, endAt: "2026-12-08T21:00:00+09:00" } },
      { ...plan, taskId: itemId }, { ...plan, group: "task" }, { ...plan, callRule: { kind: "stopMorning" } }]) });
    expect(await (await finish(db, input)).json()).toMatchObject({ items: [] });
  });

  it.each([true, false])("既存タスクとの重複または未対応の端末には返さない %#", async (supported) => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { openTasks: supported ? ["友達と ご飯"] : [] });
    stubUpstreams({ model: model([plan]) });
    const result = await finish(db, { ...input, supportsOneOffPlans: supported, supportsPlacementRules: true });
    expect(await result.json()).toMatchObject({ items: [], call: { summary: "" } });
    expect(JSON.stringify(sent)).not.toContain(title);
  });
});

describe("端末だけで確かめる休息", () => {
  const morning = { kind: "morning", ended_at: null, summary: "" };
  const note = { group: "plan", title: "休息", startAt: "2026-12-08 13:00" };
  const rest = { ...extracted.items[0], ...note, restMinutes: 20 };
  const model = (items: object[]) => Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "休息", items }) } }] });

  async function summaryOf(db: Db) {
    const [call] = await db.select("fm_calls", `select=*&id=eq.${callId}`, callRow);
    return call?.summary;
  }

  it.each([
    { selected: [0, 1, 2], expected: "文章レポートは12/08 09:00開始。タスクは12/09 18:00締切。" },
    { selected: [1], expected: "タスクは12/09 18:00締切。" },
    { selected: [2], expected: "" },
    { selected: [], expected: "" },
  ])("休息を検出した通話で、承認したタスクだけを短くまとめる %#", async ({ selected, expected }) => {
    const first = { ...extracted.items[0], title: "体調についての資料", kind: "report", goal: "睡眠", startAt: "2026-12-08T00:00:00Z" };
    const second = { ...extracted.items[0], title: "手続き", dueAt: "2026-12-09 18:00" };
    const memory = { ...extracted.items[0], group: "memory", title: "夕方は難しい" };
    const asked = stubUpstreams({ model: model([first, second, memory, rest]) });
    const { db } = fakePostgrest(morning);
    const finished = await finish(db, { supportsLocalPlans: true, transcript: "確認" });
    const { call, items } = z.object({ call: callRow, items: callItemRow.array() }).parse(await finished.json());
    expect(call.summary).toBe("");
    const acceptedIds = selected.map((index) => items[index]?.id);
    const response = await postCall(db, "apply", { acceptedIds });
    expect(await response.json()).toMatchObject({ applied: selected.length });
    const summary = await summaryOf(db);
    expect(summary).toBe(expected);
    expect(summary).not.toMatch(/休息|体調|睡眠|夕方/);
    expect(asked).toHaveLength(1);
  });

  it("抽出に失敗してもメモで休息を検出し、承認した作業を時刻順に3件までまとめる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = fakePostgrest(morning);
    stubUpstreams({ model: new Response(null, { status: 429 }) });
    const tasks = [17, 11, 12, 10].map((hour) => ({
      group: "task", title: `課題${String(hour)}`, startAt: `2026-12-08 ${String(hour)}:00`,
    }));
    const response = await finish(db, { noted: [note, ...tasks] });
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect((await postCall(db, "apply", { acceptedIds: items.map((item) => item.id) })).status).toBe(200);
    expect(await summaryOf(db)).toBe("タスクは12/08 10:00開始。タスクは12/08 11:00開始。タスクは12/08 12:00開始。ほか1件。");
  });

  it("承認が確定しなければ空、再送では既に承認した変更を含めて同じ要約に戻す", async () => {
    const plan = { id: itemId, call_id: callId, item_group: "plan", title: "変更", accepted: null,
      detail: { taskId: crypto.randomUUID(), taskTitle: "体調", summaryFromApproval: true, startAt: "2026-12-08T10:00:00Z" } };
    const task = { ...plan, id: crypto.randomUUID(), item_group: "task", detail: { summaryFromApproval: true } };
    const { db } = fakePostgrest(morning, [plan, task]);
    expect((await postCall(db, "apply", { acceptedIds: [crypto.randomUUID()] })).status).toBe(409);
    expect(await summaryOf(db)).toBe("");
    await postCall(db, "apply", { acceptedIds: [plan.id] });
    expect(await summaryOf(db)).toBe("タスクは12/08 19:00開始。");
    for (const id of [task.id, plan.id]) {
      await postCall(db, "apply", { acceptedIds: [id] });
      expect(await summaryOf(db)).toBe("タスクは12/08 19:00開始。タスクを追加。");
    }
  });

  it.each(["", extracted.summary])("休息のない通話は承認後も元の要約を保つ %#", async (summary) => {
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ ...extracted, summary }) } }] }) });
    const { db, sent } = fakePostgrest(morning);
    const response = await finish(db, { transcript: "確認" });
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect((await postCall(db, "apply", { acceptedIds: items.map((item) => item.id) })).status).toBe(200);
    expect(await summaryOf(db)).toBe(summary);
    expect(sent.filter((entry) => entry.table === "fm_calls" && entry.method === "PATCH")).toHaveLength(1);
  });

  it("言い直しの最後の時刻と分数だけを返し、確認項目・要約・反映の記憶に残さない", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-08T00:25:00Z") });
    const other = { ...extracted.items[0], group: "plan", title: "見直し" };
    const duplicate = { ...other, group: "memory", title: "休息をとる", lasting: true };
    const asked = stubUpstreams({ model: model([other, rest, { ...rest, startAt: "2026-12-08 13:30",
      restMinutes: 30, lasting: true, notedIndex: 0 }, duplicate]) });
    const { db, sent } = fakePostgrest(morning);
    const response = await finish(db, { supportsLocalPlans: true, noted: [note] });
    expect(asked[0]?.system).toContain("restMinutes");
    const { items, call } = z.object({ items: callItemRow.array(), call: callRow }).parse(await response.json());
    expect(items).toMatchObject([{ title: other.title }, {
      item_group: "plan", title: "休息", detail: { startAt: "2026-12-08T04:30:00.000Z", restMinutes: 30,
        taskId: null, taskTitle: null, lasting: false, minutes: null, category: null },
    }]);
    expect(call.summary).toBe("");
    const applied = await postCall(db, "apply", { acceptedIds: [items[0]?.id] });
    expect(await applied.json()).toMatchObject({ applied: 1 });
    expect(applyCalls(sent)).toMatchObject([{ p_tasks: [], p_plans: [], p_memories: [] }]);
    expect(JSON.stringify(sent)).not.toMatch(/休息|restMinutes|13:30|04:30/);
    expect(await (await finish(db, { supportsLocalPlans: true, noted: [note] })).json()).toMatchObject({ items: [] });
  });

  it.each([10, 60, null])("開始時刻をメモから補い、分数 %s の省略時は20分にする", async (minutes) => {
    stubUpstreams({ model: model([{ ...rest, startAt: null, restMinutes: minutes, notedIndex: 0 }]) });
    const { db, sent } = fakePostgrest(morning);
    const response = await finish(db, { supportsLocalPlans: true, noted: [note] });
    expect(await response.json()).toMatchObject({
      items: [{ detail: { startAt: "2026-12-08T04:00:00.000Z", restMinutes: minutes ?? 20 } }],
    });
    expect(sent.some((entry) => entry.method === "POST")).toBe(false);
  });

  it("異なる題名のメモも再登録せず、休息だけの反映は空の一覧で通話を閉じる", async () => {
    const renamed = { ...rest, title: "ひとやすみ" };
    stubUpstreams({ model: model([renamed]) });
    const { db, sent } = fakePostgrest(morning);
    const response = await finish(db, { supportsLocalPlans: true, noted: [{ ...note, title: renamed.title }] });
    expect(await response.json()).toMatchObject({ items: [{ title: "休息", detail: { restMinutes: 20 } }] });
    const applied = await postCall(db, "apply", { acceptedIds: [] });
    expect(await applied.json()).toMatchObject({ applied: 0 });
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: [], p_tasks: [], p_plans: [], p_memories: [], p_end_call: true }]);
    expect(JSON.stringify(sent)).not.toMatch(/休息|ひとやすみ|restMinutes/);
  });

  it("通話の最後に見送った場合は途中のメモから復活させない", async () => {
    stubUpstreams({ model: model([]) });
    const { db, sent } = fakePostgrest(morning);
    const response = await finish(db, { supportsLocalPlans: true, noted: [note], transcript: "見送り" });
    expect(await response.json()).toMatchObject({ items: [], call: { summary: "" } });
    expect(JSON.stringify(sent)).not.toMatch(/休息|restMinutes/);
  });

  it.each([9, 20.5, 61])("範囲外や小数の分数 %s は抽出で受け付けない", async (minutes) => {
    stubUpstreams({ model: model([{ ...rest, restMinutes: minutes }]) });
    const { db, sent } = fakePostgrest(morning);
    const result = await finish(db, { supportsLocalPlans: true, transcript: "確認" });
    expect(await result.json()).toEqual({ error: "model_output_invalid" });
    expect(sent.every((entry) => entry.method === "GET")).toBe(true);
  });

  it.each([[], [{ ...rest, startAt: "2026-12-08" }], [{ ...rest, startAt: "2026-12-08 25:00" }],
    [{ ...rest, taskId: itemId }], [{ ...rest, group: "memory" }], [{ ...rest, group: "task" }]])
  ("見送り・時刻なし・別の種類への混入は保存も表示もしない %#", async (...items) => {
    stubUpstreams({ model: model(items) });
    const { db, sent } = fakePostgrest(morning);
    const response = await finish(db, { supportsLocalPlans: true, transcript: "確認" });
    expect(await response.json()).toMatchObject({ call: { summary: "" }, items: [] });
    expect(JSON.stringify(sent)).not.toMatch(/休息|restMinutes/);
  });

  it.each([["morning", false], ["morning", true], ["manual", true]] as const)(
    "抽出に失敗したときもメモの行は保存せず、対応版の朝だけに返す %s %s", async (kind, supportsLocalPlans) => {
      stubUpstreams({ model: new Response(null, { status: 429 }) });
      const { db, sent } = fakePostgrest({ ...morning, kind });
      const response = await finish(db, { supportsLocalPlans, noted: [note] });
      const items = supportsLocalPlans && kind === "morning" ? [{ detail: { restMinutes: 20 } }] : [];
      expect(await response.json()).toMatchObject({ degraded: true, items });
      expect(sent.some((entry) => entry.method === "POST")).toBe(false);
    },
  );
});

describe("夜に置き直した作業と理由の確認", () => {
  const evening = { kind: "evening", ended_at: null, summary: "" };
  const task = openTask("架空の下書き");
  const reason = { ...extracted.items[0], group: "memory", title: "材料の到着待ち", reasonLine: 1, notedIndex: 0, lasting: true };
  const note = { group: "memory", title: "材料待ち" };
  const transcript = "相手: 架空の確認\n本人: 材料がまだ届かなかった";
  const model = (items: object[], summary = reason.title) =>
    Response.json({ choices: [{ message: { content: JSON.stringify({ summary, items }) } }] });

  it.each([true, false])("既存の作業を明日に置き直し、理由は選んだときだけ7日間の短期記憶にする %s", async accept => {
    const plan = { ...extracted.items[0], group: "plan", taskId: task.id, title: task.title, startAt: "2026-12-09T10:00:00+09:00" };
    const asked = stubUpstreams({ model: model([reason, { ...reason, title: "別の理由" }, plan]) });
    const { db, sent } = fakePostgrest(evening, [], { openTasks: [task] });
    const response = await finish(db, { noted: [note], transcript: transcript + "\n本人: 明日10時でいい" });
    const { items, call } = z.object({ items: callItemRow.array(), call: callRow }).parse(await response.json());
    expect(asked).toHaveLength(1);
    expect(asked[0]?.system).toMatch(/夜の置き直し.*memoryを1件まで.*lasting=false.*体調・病気・薬/u);
    expect(asked[0]?.user).toContain("1: 本人:");
    expect(call.summary).toBe("");
    expect(items).toMatchObject([{ item_group: "plan", detail: { taskId: task.id } },
      { item_group: "memory", title: reason.title, detail: { lasting: false, category: null, minutes: null } }]);
    expect(JSON.stringify(sent)).not.toMatch(/届かなかった|reasonLine|別の理由|材料待ち/u);
    expect(applyCalls(sent)).toEqual([]);
    const acceptedIds = items.filter(i => accept || i.item_group === "plan").map(i => i.id);
    const before = Date.now();
    expect((await postCall(db, "apply", { acceptedIds })).status).toBe(200);
    const [args] = applyCalls(sent);
    expect(args?.p_plans).toMatchObject([{ task_id: task.id, planned_at: plan.startAt }]);
    expect(args?.p_tasks).toEqual([]);
    const saved = args?.p_memories.filter(m => m.body === reason.title);
    expect(saved).toHaveLength(accept ? 1 : 0);
    if (accept) {
      expect(saved?.[0]?.kind).toBe("short");
      const appliedAt = Date.parse(saved?.[0]?.expires_at ?? "") - 7 * 86_400_000;
      expect(appliedAt).toBeGreaterThanOrEqual(before);
      expect(appliedAt).toBeLessThanOrEqual(Date.now());
    }
    const summaries = sent.filter(s => s.table === "fm_calls" && s.method === "PATCH");
    expect(JSON.stringify(summaries)).not.toContain(reason.title);
  });

  it.each([
    ["evening", "本人:  ", reason.title], ["evening", "本人: 材料を待っている", "本人: 材料を待っている"],
    ["evening", "相手: 材料がまだ届かなかった", reason.title], ["evening", "本人: 風邪で休んだ", reason.title],
    ["evening", "本人: 頭が痛かった", reason.title], ["evening", "本人: 後で話す", "病気で休んだ"],
    ["evening", "本人: 後で話す", "薬を服用"], ["morning", "本人: 材料がまだ届かなかった", reason.title],
  ])("本人の発言が根拠にない理由、健康に関わる理由、夜以外の理由はメモからも復活させない %#", async (kind, source, title) => {
    const asked = stubUpstreams({ model: model([{ ...reason, title }], title) });
    const { db, sent } = fakePostgrest({ ...evening, kind });
    const response = await finish(db, { transcript: "相手: 確認\n" + source, noted: [note] });
    expect(await response.json()).toMatchObject({ items: [], call: { summary: "" } });
    expect(sent.some(s => s.method === "POST")).toBe(false);
    if (kind !== "evening") expect(asked[0]?.system).not.toContain("夜の置き直し");
  });

  it("長期の整理案が同時にあっても今日の理由は1件だけ短期に残す", async () => {
    const { db } = fakePostgrest(evening, [], { consent: AI_CONSENT_VERSION });
    const changes = ["材料の 到着待ち", "図から先に準備する", note.title].map(body => ({ action: "add", body, contextKind: "way", context: null }));
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("anthropic")
      ? Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }] })
      : model([reason, { ...reason, reasonLine: null }])));
    const response = await postCall(db, "finish", { transcript, noted: [note] }, "test");
    expect(await response.json()).toMatchObject({ items: [
      { title: reason.title, detail: { lasting: false } },
      { title: changes[1]?.body, detail: { lasting: true, memoryChange: { action: "add" } } },
    ] });
  });
});

describe("通話後の長期記憶の整理", () => {
  const memory = (body: string) => ({ id: crypto.randomUUID(), kind: "long", body, created_at: "2026-12-08T00:00:00Z", expires_at: null });
  const old = memory("教材は前の版");
  const gone = memory("火曜は講義");
  const added = { action: "add", body: "下書きは手書き", contextKind: "way", context: null };
  const plain = { ...extracted.items[0], group: "memory", title: added.body, lasting: true };
  const controller = new AbortController();
  async function run(changes: object[], consent: string | null = AI_CONSENT_VERSION, key = "test", supported = true, failure = "") {
    const state = fakePostgrest({ ended_at: null, summary: "" }, [], { consent, long: [old, gone, memory("体調の情報")] });
    const claude = vi.fn<(init: RequestInit) => Promise<Response>>(() => {
      if (failure === "timeout") { controller.abort(); return Promise.reject(new DOMException("timeout", "TimeoutError")); }
      if (failure === "http") return Promise.resolve(Response.json({ error: { code: "private" } }, { status: 503 }));
      return Promise.resolve(Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }] }));
    });
    const input = { transcript: "教材を新版に変えた。火曜の講義は終了した\n体調を話す", noted: [{ group: "memory", title: plain.title }] };
    const openai = vi.fn(() => Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify({
      summary: "", items: [plain, { ...plain, title: "病気の情報" }, { ...plain, title: "停止", callRule: { kind: "stopMorning" } }],
    }) } }] })));
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => url === "https://api.anthropic.com/v1/messages" ? claude(init) : openai());
    const response = await postCall(state.db, "finish", input, key, supported);
    expect(response.status).toBe(200);
    expect(openai).toHaveBeenCalledTimes(1);
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(items.filter((i) => i.detail.callRule)).toHaveLength(1);
    return { ...state, claude, items: items.filter((i) => !i.detail.callRule) };
  }

  it("承認済みの長期記憶だけを渡し、整理案と通常の抽出を二重に足さず、選んだIDだけを反映する", async () => {
    const { claude, items, db, sent } = await run([added, { action: "update", contradictions: [0], body: "教材は新版", contextKind: "fact", context: null },
      { action: "remove", index: 1 }, { ...added, body: "薬を飲む" }, { action: "remove", index: 10 }]);
    const payload = claude.mock.calls[0]?.[0].body;
    assert(typeof payload === "string");
    const message = z.object({ messages: z.tuple([z.object({ content: z.string() })]) }).parse(JSON.parse(payload)).messages[0];
    expect(JSON.parse(message.content)).toEqual({ transcript: "教材を新版に変えた。火曜の講義は終了した", memories: [old, gone].map(({ body, created_at }, index) =>
      ({ index, body, kind: "fact", observedAt: created_at })) });
    expect(payload).not.toContain(old.id);
    expect(items[1]?.detail.memoryInfo).toMatchObject({
      replacement: { id: old.id, before: old.body, relation: "contradicts" }, question: "前は「教材は前の版」と聞きました。今は「教材は新版」ですか？",
    });
    expect(items.map((i) => i.detail.memoryChange)).toEqual([
      { action: "add", contextKind: "way", context: null },
      { action: "update", id: old.id, before: old.body, contextKind: "fact", context: null },
      { action: "remove", id: gone.id, before: gone.body },
    ]);
    const acceptedIds = items.slice(1).map((i) => i.id);
    expect((await postCall(db, "apply", { acceptedIds })).status).toBe(409);
    expect(await (await postCall(db, "apply", { acceptedIds }, "test")).json()).toMatchObject({ applied: 2 });
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: acceptedIds, p_memories: [] }]);
  });

  const time = { weekdays: [2, 4], startMinute: 540, endMinute: 660, stance: "suits", load: "heavy" };
  const item = (title: string, contextKind: string, context: object | null) =>
    ({ ...plain, title, memory: { attributes: { contextKind, context }, duplicates: [], contradictions: [], refinements: [] } });
  const output = (items: object[]) => Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "", items }) } }] });

  it("本人が既知のことを繰り返しただけなら、どちらのモデルにも送らない", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION, long: [old, gone] });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const response = await postCall(db, "finish", { transcript: "キャラクター: 前提は？\n本人: 教材は 前の版。火曜は講義。" }, "test");
    expect(await response.json()).toMatchObject({ items: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("聞き手の「変えた」「終了した」を本人が記憶を訂正した根拠にしない", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION, long: [old, gone] });
    const changes = [{ action: "remove", index: 1 }];
    const title = "教材は新版";
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("anthropic")
      ? Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }] })
      : output([{ ...plain, title, memory: {
        attributes: { contextKind: "fact", context: null }, duplicates: [], contradictions: [0], refinements: [],
      } }])));
    const transcript = "キャラクター: 教材を新版に変えた？ 火曜の講義は終了した？\n本人: 教材の見出しまで読んだ";
    const response = await postCall(db, "finish", { transcript }, "test");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [] });
  });

  it("一方の整理案にない時間・場所の好みも通話後の確認項目に残す", async () => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    const place = { place: "home", name: null, load: "any", stance: "avoid" };
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("anthropic")
      ? Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes: [added] } }] })
      : output([item("月水の朝は重い作業が進む", "time", time), item("家は集中しにくい", "place", place), plain])));
    const response = await postCall(db, "finish", { transcript: "本人: 月水の朝は重い作業が進む。家は集中しにくい。下書きは手書き" }, "test");
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(items.map(row => row.detail.memoryInfo)).toEqual([
      { contextKind: "time", context: time, basis: "said", confidence: 0 },
      { contextKind: "place", context: { place: "home", load: "any", stance: "avoid" }, basis: "said", confidence: 0 },
      { contextKind: "way", context: null, basis: "said", confidence: 0 },
    ]);
    expect(sent.some(entry => entry.table === "fm_memories" && entry.method !== "GET")).toBe(false);
    expect((await postCall(db, "apply", { acceptedIds: items.map(row => row.id) }, "test")).status).toBe(200);
    expect(applyCalls(sent)[0]?.p_memories.map(row => row.kind)).toEqual(["long", "long"]);
  });

  it("同じ発言を一方が事実としたときも、別に取れた時間帯を失わず確認は1件にする", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    const title = "月水の朝は重い作業が進む";
    const changes = [{ action: "add", body: title, contextKind: "fact", context: null }];
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("anthropic")
      ? Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }] })
      : output([item(title, "time", time)])));
    const response = await postCall(db, "finish", { transcript: "本人: " + title }, "test");
    expect(await response.json()).toMatchObject({ items: [{ title, detail: {
      memoryChange: { action: "add", contextKind: "time", context: time }, memoryInfo: { contextKind: "time", context: time },
    } }] });
  });

  it("抽出できないときも、本人が明言した場所の好みだけを確認できる", async () => {
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    stubUpstreams({ model: new Response(null, { status: 503 }) });
    const transcript = "キャラクター: 家は集中しやすい？\n本人: 図書館では集中しやすい。体調が悪い。";
    const response = await finish(db, { transcript });
    expect(await response.json()).toMatchObject({ degraded: true, transcript: "", items: [
      { title: "図書館では集中しやすい", detail: { lasting: true, memoryInfo: {
        contextKind: "place", context: { name: "図書館", stance: "suits" }, confidence: 0,
      } } },
    ] });
    expect(JSON.stringify(sent)).not.toMatch(/キャラクター|体調が悪い/u);
  });

  it("旧版で受けられない変更と繰り返しの生活枠は構造を保って同じ確認待ちに送る", async () => {
    const prior = { ...memory("月水の朝は重い作業を避ける"), context_kind: "time", context: { ...time, stance: "avoid" } };
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION, long: [prior] });
    const weekly = { weekdays: [3], startMinute: 660, endMinute: 720, blocksCalls: false };
    const asked = stubUpstreams({ model: output([item("月水の朝は重い作業が進む", "time", time), item("火曜の授業", "routine", weekly)]) });
    const result = await finish(db, { transcript: "本人: 月水の朝は重い作業が進む。火曜11時から12時は授業" });
    expect(await result.json()).toMatchObject({ items: [] });
    expect(asked[0]?.system).toContain("観測した日 2026-12-08");
    expect(asked[0]?.system).not.toContain(prior.id);
    expect(JSON.stringify(asked[0]?.schema)).not.toContain('"default"');
    expect(sent.find(request => request.table === "rpc/fm_save_ingestion")?.body).toMatchObject({
      p_source: "call", p_tasks: [], p_items: [
        { kind: "preference", replacement: { id: prior.id, before: prior.body, relation: "contradicts" },
          observed_at: "2026-12-08T00:19:15Z", structured: { contextKind: "time", context: time } },
        { kind: "routine", structured: weekly },
      ],
    });
  });

  it("通常の抽出が失敗しても、別に取り出せた長期の記憶は本人が確認できる", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("anthropic")
      ? Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes: [added] } }] })
      : Response.json({}, { status: 503 })));
    const response = await postCall(db, "finish", { transcript: "本人: 下書きは手書き" }, "test");
    expect(await response.json()).toMatchObject({ degraded: true, items: [{ detail: { memoryInfo: { contextKind: "way" } } }] });
  });

  it("同じ本文・同じ対象の反復と、体調に関する提案は除く", async () => {
    const { items } = await run([added, { ...added, body: "下書きは 手書き" }, { action: "remove", index: 0 },
      { action: "update", contradictions: [0], body: "新しい本文", contextKind: "fact", context: null }, { ...added, body: "体 調が変わった" }]);
    expect(items.map((i) => i.title)).toEqual([added.body, old.body]);
  });

  it("電話の規則を抽出前の題名でも確認用の題名でも長期記憶に重ねない", async () => {
    const { items } = await run([added, { ...added, body: "停止" }, { ...added, body: "朝の電話を止める" }]);
    expect(items.map(item => item.title)).toEqual([added.body]);
  });

  it("OpenAI の抽出が終わる前に記憶の整理も始める", async () => {
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { consent: AI_CONSENT_VERSION });
    let release: (() => void) | undefined;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("anthropic")) {
        calls.push("整理");
        release?.();
        return Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes: [] } }] });
      }
      calls.push("抽出開始");
      await waiting;
      calls.push("抽出終了");
      return Response.json({ choices: [{ message: { content: JSON.stringify(extracted) } }] });
    });
    expect((await postCall(db, "finish", { transcript: "架空の教材" }, "test")).status).toBe(200);
    expect(calls).toEqual(["抽出開始", "整理", "抽出終了"]);
  });

  it.each([[null, "test", true], ["ai-v1", "test", true], [AI_CONSENT_VERSION, "", true], [AI_CONSENT_VERSION, "test", false]] as const)(
    "同意なし・旧版・鍵なしでは送らず、通常の抽出を残す %#", async (consent, key, supported) => {
      const { claude, items, db, sent } = await run([added], consent, key, supported);
      expect(claude).not.toHaveBeenCalled();
      expect(items.map((i) => i.title)).toEqual([plain.title]);
      expect(items[0]?.detail).not.toHaveProperty("memoryChange");
      const acceptedIds = items.map(item => item.id);
      expect((await postCall(db, "apply", { acceptedIds }, key, supported)).status).toBe(200);
      expect(applyCalls(sent)[0]?.p_memories).toEqual([
        { item_id: items[0]?.id, kind: "long", body: plain.title, expires_at: null, category: plain.category },
      ]);
    });

  it.each(["timeout", "http", "invalid"])("25秒の期限切れ・失敗・6件以上でも抽出は返す %s", async (failure) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    if (failure === "timeout") timeout.mockImplementation(ms => ms === 25_000 ? controller.signal : deadline(ms));
    const { claude, items } = await run(Array.from({ length: 6 }, () => added), AI_CONSENT_VERSION, "test", true, failure);
    expect(timeout).toHaveBeenCalledWith(25_000);
    if (failure === "timeout") expect(claude.mock.calls[0]?.[0].signal).toBe(controller.signal);
    expect(claude).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([["Anthropic", "messages", failure === "timeout" ? 0 : failure === "http" ? 503 : 200]]);
    expect(items.map((i) => i.title)).toEqual([plain.title]);
  });
});

describe("電話の規則の提案", () => {
  const avoid = { kind: "avoid", weekdays: [4, 2], startMinute: 1320, endMinute: 60, blocksTasks: false };
  const memory = (rule: object) => ({ ...extracted.items[0], group: "memory", title: "時間を変える", callRule: rule });

  it.each([
    { kind: "morning" }, { kind: "morning", minutes: 239 }, { kind: "morning", minutes: 781 },
    { kind: "evening", minutes: 1079 }, { kind: "evening", minutes: 1561 },
    { kind: "stopEvening", minutes: 1200 }, { ...avoid, weekdays: [] }, { ...avoid, weekdays: [0] },
    { ...avoid, weekdays: [8] }, { ...avoid, startMinute: 60 }, { ...avoid, endMinute: 1440 },
    { ...avoid, label: "場所" }, { ...avoid, latitude: 0 }, { ...avoid, blocksTasks: null },
  ])("不完全な規則や対象外の情報を受け付けない %#", (rule) => {
    expect(callRule.safeParse(rule).success).toBe(false);
  });

  it("構造化出力の各選択肢は全キー必須で、追加のキーを許さない", () => {
    const schema = z.object({ anyOf: z.array(z.object({
      additionalProperties: z.literal(false), properties: z.record(z.string(), z.unknown()), required: z.string().array(),
    })) }).parse(z.toJSONSchema(callRule));
    expect(schema.anyOf).toHaveLength(4);
    for (const option of schema.anyOf) expect(option.required).toEqual(Object.keys(option.properties));
  });

  it("朝夜の言い直しと同じ曜日・時間帯の変更をまとめ、個別に承認しても自由文には残さない", async () => {
    const last = { ...avoid, weekdays: [2, 4], blocksTasks: true };
    const result = { ...extracted, items: [
      memory({ kind: "morning", minutes: 540 }), memory({ kind: "stopEvening" }), memory(avoid),
      memory({ kind: "stopMorning" }), memory({ kind: "evening", minutes: 1500 }), memory(last),
      { ...extracted.items[0], callRule: avoid },
    ] };
    const asked = stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { noted: [{ group: "memory", title: "時間を変える" }] });
    expect(response.status).toBe(200);
    expect(asked[0]?.system).toContain("callRule");
    expect(asked[0]?.system).toContain("callRuleに場所名は書かない");
    expect(asked[0]?.system).toContain("場所名や継続する予定名は残せる");
    const { items } = z.object({ items: callItemRow.array() }).parse(await response.json());
    expect(items).toMatchObject([
      { title: "朝の電話を止める", detail: { callRule: { kind: "stopMorning" }, category: null } },
      { title: "夜の電話を 25:00 に", detail: { callRule: { kind: "evening", minutes: 1500 } } },
      { title: "月水 22:00〜1:00 電話と作業を避ける", detail: { callRule: last } },
      { item_group: "task", detail: { callRule: null } },
    ]);
    const acceptedIds = items.slice(1, 3).map((item) => item.id);
    const applied = await postCall(db, "apply", { acceptedIds });
    expect(await applied.json()).toMatchObject({ applied: 2 });
    expect(applyCalls(sent)).toMatchObject([{ p_item_ids: acceptedIds, p_memories: [], p_weights: [], p_tasks: [] }]);
  });
});

describe("進め方の変更(weight)", () => {
  const memory = (weight: object | null, title = "進め方を変える") => ({
    ...extracted.items[0], group: "memory", title, minutes: null, category: null, goal: null, weight,
  });

  async function finishWith(items: object[], options: FakeOptions = {}) {
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ ...extracted, items }) } }] }) });
    const state = fakePostgrest({ ended_at: null, summary: "" }, [], options);
    const response = await finish(state.db, { transcript: "本人: 進め方を変えたい" });
    expect(response.status).toBe(200);
    const body: { items: { id: string; item_group: string; title: string; detail: Record<string, unknown> }[] } = await response.json();
    return { ...state, items: body.items };
  }

  it.each([
    ["skip", "『スライド作成』の『素材を集める』を省略する", { multiplier: 1, skip: true }],
    ["restore", "『スライド作成』の『素材を集める』の省略を取り消す", { multiplier: 1, skip: false }],
  ])("%s は題名を決まった形に書き換え、反映後の値を detail に入れる", async (change, title, effect) => {
    const { items } = await finishWith([memory({ kind: "slides", phaseKey: "material", change })]);
    expect(items).toMatchObject([{ item_group: "memory", title, detail: { weight: { kind: "slides", phaseKey: "material", change, ...effect } } }]);
  });

  it.each(["shorter", "longer"])("新しい抽出では %s を受け付けず、倍率も記憶も書かない", async change => {
    const items = [memory({ kind: "slides", phaseKey: "material", change })];
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ ...extracted, items }) } }] }) });
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { transcript: "本人: 見積もりを変えたい" });
    expect(response.status).toBe(502);
    expect(sent.filter(call => call.method !== "GET")).toEqual([]);
  });

  it("省略とその解除は旧倍率を変えない", async () => {
    const current = { weights: [weightRowOf("slides", "material", 0.5, true)] };
    const skipped = await finishWith([memory({ kind: "slides", phaseKey: "material", change: "skip" })], current);
    expect(skipped.items[0]?.detail.weight).toMatchObject({ multiplier: 0.5, skip: true });
    const restored = await finishWith([memory({ kind: "slides", phaseKey: "material", change: "restore" })], current);
    expect(restored.items[0]?.detail.weight).toMatchObject({ multiplier: 0.5, skip: false });
  });

  it.each([
    ["表に無い類型", { kind: "cooking", phaseKey: "build", change: "skip" }],
    ["表に無い工程", { kind: "slides", phaseKey: "polish", change: "skip" }],
    ["省略できない工程の省略", { kind: "slides", phaseKey: "build", change: "skip" }],
    ["類型全体の省略", { kind: "slides", phaseKey: "*", change: "skip" }],
  ])("%s は weight を捨て、題名はそのままのふつうの記憶として残す", async (_, weight) => {
    const { items } = await finishWith([memory(weight, "スライドは素材集めを飛ばす")]);
    expect(items).toMatchObject([{ item_group: "memory", title: "スライドは素材集めを飛ばす", detail: { weight: null } }]);
  });

  it("task と plan の項目に付いた weight は捨てる", async () => {
    const weight = { kind: "slides", phaseKey: "material", change: "skip" };
    const { items } = await finishWith([
      { ...extracted.items[0], weight },
      { ...extracted.items[0], group: "plan", title: "今日やる", weight },
    ]);
    expect(items.map((item) => item.detail.weight)).toEqual([null, null]);
  });

  it("同じ(類型, 工程)が複数あれば最後の1件だけ残す", async () => {
    const { items } = await finishWith([
      memory({ kind: "slides", phaseKey: "material", change: "skip" }, "a"),
      memory({ kind: "report", phaseKey: "outline", change: "skip" }, "b"),
      memory({ kind: "slides", phaseKey: "material", change: "restore" }, "c"),
    ]);
    expect(items.map((item) => item.title)).toEqual([
      "『文章レポート』の『構成を決める』を省略する", "『スライド作成』の『素材を集める』の省略を取り消す",
    ]);
  });

  it("task の項目は類型と量を持ち、類型の範囲を超えた量は切らずに外す", async () => {
    const task = { ...extracted.items[0], kind: "slides", quantity: 20 };
    const { items } = await finishWith([task, { ...task, title: "多すぎる", quantity: 5000 }, { ...task, title: "類型なしの量", kind: null }]);
    expect(items.map((item) => [item.detail.kind, item.detail.quantity])).toEqual([["slides", 20], ["slides", null], [null, null]]);
  });

  it("モデルが weight で題名を書き換えても、同じ題名のメモは別の行として重ならない", async () => {
    const title = "スライドの素材集めは省く";
    const weighted = memory({ kind: "slides", phaseKey: "material", change: "skip" }, title);
    stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify({ ...extracted, items: [weighted] }) } }] }) });
    const { db } = fakePostgrest({ ended_at: null, summary: "" });
    const response = await finish(db, { noted: [{ group: "memory", title }], transcript: "本人: 素材集めは省く" });
    const body: { items: { item_group: string; title: string }[] } = await response.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]?.title).toContain("素材を集める");
  });

  it("抽出の問い合わせに、類型・工程の一覧といまの進め方を入れる", async () => {
    const asked = stubUpstreams();
    const { db } = fakePostgrest({ ended_at: null, summary: "" }, [], { weights: [weightRowOf("slides", "material", 1, true)] });
    await finish(db, { transcript: "本人: 進め方を変えたい" });
    const system = asked[0]?.system ?? "";
    expect(system).toContain("slides=スライド作成(単位: 枚) 工程: outline=構成を決める(省略不可)、material=素材を集める、");
    expect(system).toContain("いまの進め方（kind/工程の key=変更）: slides/material=省略");
    expect(system).toContain("すでに覚えていても、今回の通話で話に出たなら weight として出す");
    expect(system).toContain("所要時間から行動の数を逆算しない");
    expect(system).toContain("本人が合意した行動の個数だけを actionCount");
    expect(system).not.toMatch(/shorter|longer|基準に戻す|短く見積もる|長く見積もる/u);
  });

  it("apply は weight を p_weights に入れて p_memories に入れず、task の類型と量を p_tasks に入れる", async () => {
    const state = await finishWith([
      { ...extracted.items[0], kind: "slides", quantity: 20, minutes: 190 },
      memory({ kind: "slides", phaseKey: "material", change: "skip" }),
      { ...memory(null, "朝は図書館"), lasting: true },
    ]);
    const response = await postCall(state.db, "apply", { acceptedIds: state.items.map((item) => item.id) });
    expect(await response.json()).toMatchObject({ applied: 3 });
    const [args] = applyCalls(state.sent);
    expect(args?.p_tasks).toMatchObject([{ kind: "slides", quantity: 20 }]);
    expect(args?.p_weights).toEqual([{ item_id: state.items[1]?.id, kind: "slides", phase_key: "material", multiplier: 1, skip: true }]);
    expect(args?.p_memories.map((entry) => entry.body)).toEqual(["朝は図書館"]);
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
    expect(await response.json()).toMatchObject({ applied: items.length });
    const [args] = applyCalls(sent);
    expect(args?.p_item_ids).toEqual(items.map((item) => item.id));
    expect(args?.p_tasks).toMatchObject(items.map((item) => ({ item_id: item.id, title: item.title })));
    for (const item of items) expect(item.accepted).toBe(true);
  });

  it.each([null, "2026-12-08T00:22:30Z"])("全件を見送っても確認は完了し、終了時刻（%s）が空のときだけ現在時刻を入れる", async (endedAt) => {
    const now = "2026-12-08T01:00:00.000Z";
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const items = [{ id: itemId, call_id: callId, item_group: "task", title: "課題を提出する", detail: {}, accepted: null }];
    const { db, sent } = fakePostgrest({ ended_at: endedAt, summary: "" }, items);
    const response = await postCall(db, "apply", { acceptedIds: [] });
    expect(await response.json()).toMatchObject({ applied: 0 });
    expect(applyCalls(sent)).toMatchObject([{ p_call_id: callId, p_item_ids: [], p_tasks: [], p_memories: [], p_end_call: true }]);
    expect(items[0]?.accepted).toBe(false);
    const [call] = await db.select("fm_calls", `select=*&id=eq.${callId}`, callRow);
    expect(call).toMatchObject({ ended_at: endedAt ?? now, summary: "" });
  });

  function storedTasks(count: number, accepted: boolean | null = null) {
    return Array.from({ length: count }, (_, index) => ({
      id: crypto.randomUUID(), call_id: callId, item_group: "task", title: `課題${String(index + 1)}`, detail: {}, accepted,
    }));
  }

  function tableWrites(sent: Sent[]) {
    return sent.filter((call) => call.method !== "GET" && call.table !== applyRpc);
  }

  it("応答が届かずに同じ内容を再送しても、反映済みの件数を返し、反映済みの項目の内容は送らない", async () => {
    const items = storedTasks(2);
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, items);
    const acceptedIds = items.map((item) => item.id);
    const first = await postCall(db, "apply", { acceptedIds });
    expect(await first.json()).toMatchObject({ applied: 2 });
    const resent = await postCall(db, "apply", { acceptedIds });
    expect(await resent.json()).toMatchObject({ applied: 2 });
    expect(applyCalls(sent).map((args) => args.p_tasks.map((task) => task.title))).toEqual([["課題1", "課題2"], []]);
  });

  it("反映の関数が失敗したら 502 を返して何も変えず、再送で反映する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const items = storedTasks(3);
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, items, { failures: [{ method: "POST", table: applyRpc, nth: 1 }] });
    const acceptedIds = items.map((item) => item.id);
    expect((await postCall(db, "apply", { acceptedIds })).status).toBe(502);
    expect(items.map((item) => item.accepted)).toEqual([null, null, null]);
    const [call] = await db.select("fm_calls", `select=*&id=eq.${callId}`, callRow);
    expect(call?.ended_at).toBeNull();

    const retried = await postCall(db, "apply", { acceptedIds });
    expect(await retried.json()).toMatchObject({ applied: 3 });
    expect(items.map((item) => item.accepted)).toEqual([true, true, true]);
    expect(tableWrites(sent)).toEqual([]);
  });

  it("この通話の項目でない ID が混ざっていたら 409 を返し、何も書かない", async () => {
    const items = storedTasks(2);
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, items);
    const response = await postCall(db, "apply", { acceptedIds: [items[0]?.id, crypto.randomUUID()] });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "call_items_changed" });
    expect(tableWrites(sent)).toEqual([]);
    expect(items.map((item) => item.accepted)).toEqual([null, null]);
  });

  it("見送った項目を選び直して送ると反映する", async () => {
    const items = storedTasks(1, false);
    const { db, sent } = fakePostgrest({ ended_at: "2026-12-08T00:22:30Z", summary: "" }, items);
    const response = await postCall(db, "apply", { acceptedIds: items.map((item) => item.id) });
    expect(await response.json()).toMatchObject({ applied: 1 });
    expect(items[0]?.accepted).toBe(true);
    expect(applyCalls(sent)[0]?.p_tasks.map((task) => task.title)).toEqual(["課題1"]);
  });

  it("項目の詳細から、タスク・ステップ・予定・メモと区分の色を組み立てて関数に渡す", async () => {
    const now = "2026-12-08T01:00:00.000Z";
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const later = (days: number) => new Date(Date.parse(now) + days * 86_400_000).toISOString();
    const item = (item_group: string, title: string, detail: Record<string, unknown>, accepted: boolean | null = null) => ({
      id: crypto.randomUUID(), call_id: callId, item_group, title, detail, accepted,
    });
    const task = item("task", "水理学のレポート", {
      minutes: 60, dueAt: "2026-12-10T09:00:00+09:00", category: `  ${"区".repeat(30)} `, goal: "提出する",
    });
    const plan = item("plan", "水理学を明日に動かす", { taskTitle: "水理学", dueAt: "2026-12-09T18:00:00+09:00" });
    const lasting = item("memory", "朝は図書館で勉強する", { lasting: true, category: "生活" });
    const brief = item("memory", "今週は実習が多い", {});
    const done = item("task", "反映済みの課題", {}, true);
    const items = [task, plan, lasting, brief, done];
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, items);
    const response = await postCall(db, "apply", { acceptedIds: items.map((entry) => entry.id) });
    expect(await response.json()).toMatchObject({ applied: 5 });

    const [args] = applyCalls(sent);
    assert.isDefined(args);
    const taskId = args.p_tasks[0]?.id ?? "";
    expect(z.uuid().safeParse(taskId).success).toBe(true);
    expect(args.p_tasks).toEqual([{
      item_id: task.id, id: taskId, title: task.title, category: "区".repeat(24), due_at: "2026-12-10T09:00:00+09:00", planned_at: null,
      goal: "提出する", kind: null, quantity: null,
    }]);
    expect(args.p_steps).toEqual([{ task_id: taskId, title: task.title, minutes: 25, position: 0 }]);
    expect(args.p_plans).toEqual([{ item_id: plan.id, task_id: null, task_title: "水理学", due_at: "2026-12-09T18:00:00+09:00", planned_at: null }]);
    expect(args.p_memories).toEqual([
      { item_id: lasting.id, kind: "long", body: lasting.title, expires_at: null, category: "生活" },
      { item_id: brief.id, kind: "short", body: brief.title, expires_at: later(7), category: null },
    ]);
    expect(args.p_category_colors).toEqual(["#3EC5AD", "#887DDD", "#7491D0", "#C94EB9", "#E97660"]);
  });
});

describe("未応答の着信から本人の確認まで", () => {
  const minute = 60_000;
  const first = start + 5 * minute;
  const auto = { ...rules(), morningCallAuto: true, wakeMinutes: 465 };
  const answer = { reason: "sleeping", preferredMinutes: null, sourceLine: 1, timeLine: null };
  const question = "キャラクター: 火曜の朝の電話、どないしたん？";
  const reply = "本人: まだ寝ていた。";
  const transcript = [question, reply].join("\n");
  const previousSupport = "?supportsMemoryChanges=true&supportsMissedCalls=true";
  const support = previousSupport + "&supportsEveningShifts=true";
  const evening = { ...auto, morningMinutes: null, eveningMinutes: 1320, eveningCallAuto: true };
  const nightAt = start + 14 * 60 * minute;
  const nightQuestion = "キャラクター: 火曜の夜の電話、どないしたん？";
  const nightReply = "本人: 会議中で手が離せなかった。";
  const nightText = [nightQuestion, nightReply, "キャラクター: 火曜の夜は何時ごろなら出やすい？", "本人: 夜9時半なら出られる"].join("\n");
  const nightAnswer = { ...answer, reason: "busy", preferredMinutes: 1290, timeLine: 3 };

  async function setup({ withLifeContext = false, failQuestion = false, night = false, previous = false, failApply = false } = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    const { db, sent } = fakePostgrest({ ended_at: null, summary: "" }, [], {
      consent: withLifeContext ? AI_CONSENT_VERSION : null,
      eveningMinutes: night ? evening.eveningMinutes : null,
      failures: failQuestion ? [{ method: "PATCH", table: "fm_calls", nth: 1 }]
        : failApply ? [{ method: "POST", table: applyRpc, nth: 1 }] : [],
    });
    const { object, values } = await schedulerWithQuestion(await ringEnv("FEEDBACK"));
    apns(200);
    await object.setDevice(token, "production");
    await object.setRules(night ? evening : auto);
    for (const elapsed of [0, 10, 11]) {
      vi.setSystemTime((night ? nightAt : first) + elapsed * minute);
      await object.alarm();
    }
    const api = new Hono<AppEnv>().use("*", async (c, next) => {
      c.set("db", db);
      c.set("user", { userId: "user-1", accessToken: "" });
      await next();
    }).route("/", calls).route("/", callReview).onError((error, c) => {
      if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
      throw error;
    });
    const bindings = { ...env, ...(withLifeContext ? { ANTHROPIC_API_KEY: "fixture" } : {}),
      CALL_SCHEDULER: { idFromName: () => "user-1", get: () => object } };
    const request = (path: string, body?: object) => api.request("/calls" + path, {
      method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }, bindings);
    function begin(kind: string) {
      vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ token: "" })));
      return request("", { kind, now: new Date().toISOString(), events: [] });
    }
    async function open(kind = "manual") {
      const result = await begin(kind);
      expect(result.status).toBe(201);
      return z.object({ variables: z.object({ call_goal: z.string() }) }).parse(await result.json()).variables.call_goal;
    }
    const query = previous ? previousSupport : support;
    async function review(response: object | null, text = transcript, supported = true, extra: object[] = [], noted: object[] = []) {
      const result = { summary: text, missedAnswer: response, items: extra };
      const asked = stubUpstreams({ model: Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }) });
      const res = await request(`/${callId}/finish${supported ? query : ""}`, { transcript: text, noted });
      expect(res.status).toBe(200);
      const body = z.object({ call: callRow, items: callItemRow.array() }).parse(await res.json());
      return { ...body, asked: asked[0] };
    }
    const apply = (ids: string[]) => request(`/${callId}/apply${query}`, { acceptedIds: ids });
    return { object, values, sent, begin, open, review, apply, request };
  }

  it("着信に出られなかった理由はどの通話でも聞かない", async () => {
    const { open } = await setup();
    expect(await open("nudge")).not.toContain("出られなかった");
    expect(await open()).not.toContain("出られなかった");
    expect(await open("checkin")).not.toContain("出られなかった");
  });

  it("24時間を過ぎたら目標にも抽出にも含めない", async () => {
    const { open, review } = await setup();
    vi.setSystemTime(first + DAY + 1);
    expect(await open()).not.toContain("出られなかった");
    const { items, asked } = await review(answer);
    expect(asked?.system).not.toContain("missedAnswer");
    expect(items).toEqual([]);
  });

  it("通話開始の保存が失敗しても次の通話で不在の理由を聞かない", async () => {
    const { begin, open } = await setup({ failQuestion: true });
    expect((await begin("manual")).status).toBe(502);
    expect(await open("checkin")).not.toContain("火曜の朝の電話に出られなかった");
    expect(await open()).not.toContain("火曜の朝の電話に出られなかった");
  });

  it.each([true, false])("寝ていたと答えた後、選択したときだけ火曜を30分遅らせる（選択 %s）", async (accept) => {
    const { object, values, sent, open, review, apply } = await setup();
    await open("checkin");
    const { call, items, asked } = await review(answer);
    expect(asked?.user).toBe("0: " + question + "\n1: " + reply);
    expect(asked?.system).toContain("火曜の朝の電話に出られなかった理由");
    expect(call.summary).toBe("");
    expect(items).toMatchObject([{ title: "火曜の朝の電話を30分おそくする", detail: {
      callRule: { kind: "missed", callKind: "morning", weekday: 3, reason: "sleeping", preferredMinutes: null, at: first },
    } }]);
    expect(values.get("history")).toMatchObject({ morningShifts: {} });
    const ids = accept ? items.map(item => item.id) : [];
    for (let i = 0; i < 2; i++) expect((await apply(ids)).status).toBe(200);
    expect(applyCalls(sent)[0]?.p_memories).toEqual([]);
    const history = JSON.stringify(values.get("history"));
    expect(history.includes("sleeping")).toBe(accept);
    vi.setSystemTime(start + 7 * DAY);
    await object.setQuestion(Date.now() + DAY, Date.now());
    await object.setRules(auto);
    expect((await object.status()).morning).toBe(new Date(first + 7 * DAY + (accept ? 30 : 0) * minute).toISOString());
  });

  it("本人が答えた出やすい時刻を1件だけ出し、全曜日の指定にしない", async () => {
    const { open, review, apply, values } = await setup();
    await open();
    const text = [question, "本人: 電車で移動中だった", "キャラクター: 何時なら出やすい？", "本人: 8時半なら出られる"].join("\n");
    const repeated = { ...extracted.items[0], group: "memory", title: "朝の電話を8時半に", callRule: { kind: "morning", minutes: 510 } };
    const notes = [{ group: "memory", title: "火曜の朝の電話は8時半ごろにする" }];
    const { items } = await review({ ...answer, reason: "commuting", preferredMinutes: 510, timeLine: 3 }, text, true, [repeated], notes);
    expect(items).toMatchObject([{ title: "火曜の朝の電話を8:30ごろにする" }]);
    expect((await apply(items.map(item => item.id))).status).toBe(200);
    expect(values.get("history")).toMatchObject({ morningShifts: { 3: 30 }, slots: { "morning:3": { feedback: { reason: "commuting" } } } });
  });

  it.each([true, false])("出なかった夜の希望を選んだときだけ次の同じ曜日に反映する（選択 %s）", async accept => {
    const { object, open, review, values, apply, sent } = await setup({ night: true });
    const goal = await open("morning");
    expect(goal).not.toMatch(/出られなかった|何時ごろ|理由/u);
    const repeated = { ...extracted.items[0], group: "memory", title: "夜の時刻", callRule: { kind: "evening", minutes: 1290 } };
    const { call, items } = await review(nightAnswer, nightText, true, [repeated], [{ group: "memory", title: "火曜の夜の電話は21時半" }]);
    expect(call.summary).toBe("");
    expect(items).toMatchObject([{ title: "火曜の夜の電話を21:30に近づける", detail: {
      callRule: { kind: "missed", callKind: "evening", weekday: 3, at: nightAt, reason: "busy", preferredMinutes: 1290, adjustsTime: true },
    } }]);
    expect(values.get("history")).not.toHaveProperty("eveningShifts");
    const ids = items.map(item => item.id);
    for (let i = 0; i < 2; i++) expect((await apply(accept ? ids : [])).status).toBe(200);
    if (!accept) expect((await apply(ids)).status).toBe(409);
    expect(applyCalls(sent)[0]?.p_memories).toEqual([]);
    expect(values.get("history")).toMatchObject({ morningShifts: {} });
    await object.setQuestion(nightAt + 2 * DAY, Date.now() + 1);
    expect((await object.status()).evening).toBe(new Date(nightAt + DAY).toISOString());
    vi.setSystemTime(start + 7 * DAY);
    await object.setQuestion(Date.now() + DAY, Date.now());
    await object.setRules(evening);
    expect((await object.status()).evening).toBe(new Date(nightAt + 7 * DAY - (accept ? 30 : 0) * minute).toISOString());
    expect(JSON.stringify(values.get("history")).includes("busy")).toBe(accept);
  });

  it("夜の承認に失敗したら動かさず、再送時に同期情報がなくてもプロフィールから差だけ保存する", async () => {
    const { object, open, review, apply, values } = await setup({ night: true, failApply: true });
    await open();
    const ids = (await review(nightAnswer, nightText)).items.map(item => item.id);
    expect((await apply(ids)).status).toBe(502);
    expect(values.get("history")).not.toHaveProperty("eveningShifts");
    await object.clear();
    expect((await apply(ids)).status).toBe(200);
    expect(values.get("history")).toMatchObject({ eveningShifts: { 3: -30 } });
    expect((await object.status()).evening).toBeNull();
  });

  it.each([
    ["9時半", 1290, "21:30", -30], ["夜の9時半", 1290, "21:30", -30], ["深夜0時", 0, "翌0:00", 120],
    ["翌1時", 60, "翌1:00", 120], ["夜の9時半ごろです。", 1290, "21:30", -30],
    ["火曜なら21:30でお願い", 1290, "21:30", -30],
  ] as const)("火曜の夜に出やすい「%s」を翌日の曜日や全曜日の指定に変えない", async (spoken, preferredMinutes, time, shift) => {
    const { open, review, apply, values } = await setup({ night: true });
    await open();
    const minutes = preferredMinutes < 720 ? preferredMinutes + 1440 : preferredMinutes;
    const fixed = { ...extracted.items[0], group: "memory", title: "夜の時刻", callRule: { kind: "evening", minutes } };
    const text = nightText.replace("夜9時半なら出られる", spoken);
    const { items } = await review({ ...nightAnswer, preferredMinutes }, text, true, [fixed]);
    expect(items).toMatchObject([{ title: `火曜の夜の電話を${time}に近づける`, detail: { callRule: { weekday: 3, preferredMinutes } } }]);
    expect((await apply(items.map(item => item.id))).status).toBe(200);
    expect(values.get("history")).toMatchObject({ eveningShifts: { 3: shift } });
  });

  it.each([
    ["21時半まで会議中だった", 1290], ["朝9時半なら出られる", 570],
    ["水曜の夜9時半なら出られる", 1290], ["21時半は出られない", 1290],
  ] as const)("予定の時刻、別の朝や曜日、断った時刻を夜の希望にしない（%s）", async (spoken, preferredMinutes) => {
    const { open, review } = await setup({ night: true });
    await open();
    const text = nightQuestion + "\n本人: 手が離せなかった。" + spoken;
    expect((await review({ ...nightAnswer, preferredMinutes, timeLine: null }, text)).items).toEqual([]);
  });

  it.each([
    "21時半まで会議中だった", "会議は21時半", "朝の9時半なら出られる", "21時半は出られません",
    "火曜じゃなく水曜の夜9時半なら出やすい", "21時半なら難しい", "9時半でお願いするのは今日だけ",
  ])("希望を聞いた直後でも「%s」を曜日別の変更や毎晩の指定にしない", async spoken => {
    const { open, review } = await setup({ night: true });
    await open();
    const fixed = { ...extracted.items[0], group: "memory", title: "夜の時刻", callRule: { kind: "evening", minutes: 1290 } };
    expect((await review(nightAnswer, nightText.replace("夜9時半なら出られる", spoken), true, [fixed])).items).toEqual([]);
  });

  it.each([["寝ていた", "sleeping"], ["具合が悪かった", "other"]])("夜に希望なしは理由の区分 %s だけを残す", async (reason, code) => {
    const { open, review, apply, values, sent } = await setup({ night: true });
    await open();
    const { call, items } = await review(answer, nightQuestion + "\n本人: " + reason, true, [], [{ group: "memory", title: reason }]);
    expect(call.summary).toBe("");
    expect(items[0]?.title).toContain("（記録だけ）");
    expect(items).toMatchObject([{ detail: {
      callRule: { callKind: "evening", reason: code, preferredMinutes: null },
    } }]);
    expect((await apply(items.map(item => item.id))).status).toBe(200);
    expect(values.get("history")).toMatchObject({ slots: { "evening:3": { feedback: { reason: code } } } });
    expect(values.get("history")).not.toHaveProperty("eveningShifts");
    if (code === "other") expect(JSON.stringify([sent, items, values.get("history")])).not.toContain(reason);
  });

  it("体調の説明と夜の希望を別々に聞いた場合も、説明は残さず other と承認した差だけを使う", async () => {
    const { open, review, apply, values, sent } = await setup({ night: true });
    await open();
    const reason = "具合が悪かった";
    const text = nightText.replace(nightReply, "本人: " + reason);
    const { call, items } = await review(nightAnswer, text, true, [], [{ group: "memory", title: reason }]);
    expect(call.summary).toBe("");
    expect(items).toMatchObject([{ detail: { callRule: { reason: "other", preferredMinutes: 1290, adjustsTime: true } } }]);
    expect((await apply(items.map(item => item.id))).status).toBe(200);
    expect(values.get("history")).toMatchObject({ eveningShifts: { 3: -30 }, slots: { "evening:3": { feedback: { reason: "other" } } } });
    expect(JSON.stringify([sent, items, values.get("history")])).not.toContain(reason);
  });

  it("夜の時刻に未対応の版は理由だけ。新版の時刻を旧版に返さず、反映もさせない", async () => {
    const old = await setup({ night: true, previous: true });
    await old.open();
    const legacy = await old.review(nightAnswer, nightText);
    expect(legacy.items).toMatchObject([{ title: "火曜の夜は手が離せなかった（記録だけ）", detail: { callRule: { preferredMinutes: null } } }]);
    expect((await old.apply(legacy.items.map(i => i.id))).status).toBe(200);
    expect(old.values.get("history")).not.toHaveProperty("eveningShifts");
    const { open, review, request, values } = await setup({ night: true });
    await open();
    const { items } = await review(nightAnswer, nightText);
    for (const query of ["", previousSupport]) {
      expect((await request(`/${callId}/finish${query}`, { transcript: nightText })).status).toBe(409);
      expect(await (await request("/pending" + query)).json()).toEqual({ calls: [] });
      expect((await request(`/${callId}/apply${query}`, { acceptedIds: items.map(i => i.id) })).status).toBe(409);
    }
    expect(await (await request("/pending" + support)).json()).toMatchObject({ calls: [{ items }] });
    expect(values.get("history")).not.toHaveProperty("eveningShifts");
  });

  it("体調の理由は other に直し、要約・記憶・確認項目・履歴に本文を残さない", async () => {
    const { open, review, apply, sent, values } = await setup();
    await open();
    const title = "具合が悪かった";
    const extra = [{ ...extracted.items[0], group: "memory", title }];
    const { items } = await review(answer, question + "\n本人: " + title, true, extra, [{ group: "memory", title }]);
    expect(items).toMatchObject([{ title: "火曜の朝はその他の理由（記録だけ）", detail: { callRule: { reason: "other" } } }]);
    expect((await apply(items.map(item => item.id))).status).toBe(200);
    expect(JSON.stringify([sent, items, values.get("history")])).not.toContain(title);
  });

  it("other の説明は通話中のメモにも通常の記憶にも残さない", async () => {
    const { open, review, sent } = await setup();
    await open();
    const reason = "充電が切れていた";
    const extra = [{ ...extracted.items[0], group: "memory", title: reason }];
    const { items } = await review({ ...answer, reason: "other" }, question + "\n本人: " + reason + "。", true, extra,
      [{ group: "memory", title: reason }]);
    expect(items).toMatchObject([{ title: "火曜の朝はその他の理由（記録だけ）" }]);
    expect(JSON.stringify(sent)).not.toContain(reason);
  });

  it("確認待ちの間に端末の規則が消えても、プロフィールの起床を基準に本人の時刻を反映する", async () => {
    const { open, review, apply, object, values } = await setup();
    await open();
    const text = question + "\n本人: 寝てた。8時半なら出られる。";
    const { items } = await review({ ...answer, preferredMinutes: 510 }, text);
    await object.clear();
    expect((await apply(items.map(item => item.id))).status).toBe(200);
    expect(values.get("history")).toMatchObject({ morningShifts: { 3: 30 } });
    expect((await object.status()).morning).toBeNull();
  });

  it.each([null, { ...answer, sourceLine: 0 }, { ...answer, sourceLine: 100 }, { ...answer, reason: "busy" },
    { ...answer, preferredMinutes: 510 }, { ...answer, preferredMinutes: 510, timeLine: 0 }])(
    "無回答・本人以外・根拠なしの理由や時刻は項目にしない (%#)", async response => {
      const { open, review } = await setup();
      await open();
      expect((await review(response)).items).toEqual([]);
    });

  it("旧版の終了処理で作らず、新版で作った項目は旧版の再送・未確認一覧・反映からも保護する", async () => {
    const old = await setup();
    await old.open();
    expect((await old.review(answer, transcript, false)).items).toEqual([]);
    const { open, review, request, values } = await setup();
    await open();
    const { items } = await review(answer);
    const prefix = `/${callId}/`;
    expect((await request(prefix + "finish?supportsMemoryChanges=true", { transcript })).status).toBe(409);
    expect(await (await request("/pending?supportsMemoryChanges=true")).json()).toEqual({ calls: [] });
    expect(await (await request("/pending" + support)).json()).toMatchObject({ calls: [{ items }] });
    expect((await request(prefix + "apply?supportsMemoryChanges=true", { acceptedIds: items.map(i => i.id) })).status).toBe(409);
    expect(values.get("history")).not.toHaveProperty("morningShifts.3");
  });

  it.each([
    ["sleeping", "寝ていませんでした"], ["commuting", "移動中じゃありません"], ["busy", "忙しくなかった"],
    ["other", "答えたくありません"], ["other", "理由は言いません"], ["sleeping", "寝ていたのは友人だよ"],
  ])("否定や辞退、本人以外の事情で理由を作らない (%#)", async (reason, source) => {
    const { open, review } = await setup();
    await open();
    expect((await review({ ...answer, reason }, question + "\n本人: " + source)).items).toEqual([]);
  });

  it("別の話題で答えた時刻を電話の希望にすり替えない", async () => {
    const { open, review } = await setup();
    await open();
    const text = transcript + "\nキャラクター: 課題は何時にやる？\n本人: 8時半";
    expect((await review({ ...answer, preferredMinutes: 510, timeLine: 3 }, text)).items).toEqual([]);
  });

  it("電話の理由を記憶に重ねず、別に話した長期の事情は生活文脈の提案に残す", async () => {
    const { open, request } = await setup({ withLifeContext: true });
    await open();
    const recurring = "毎週火曜は1限があり電車で通学する";
    const changes = ["電話に出られなかったのは通学中だったから", recurring]
      .map(body => ({ action: "add", body, contextKind: "fact", context: null }));
    const result = { summary: "", missedAnswer: { ...answer, reason: "commuting" }, items: [] };
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("anthropic")
      ? Response.json({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "life_context", input: { changes } }] })
      : Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] })));
    const text = question + "\n本人: 通学中だったよ。\n本人: " + recurring;
    const finished = await request("/" + callId + "/finish" + support, { transcript: text });
    expect(await finished.json()).toMatchObject({ items: [
      { detail: { callRule: { kind: "missed", reason: "commuting" } } },
      { title: recurring, detail: { memoryChange: { action: "add", contextKind: "fact" } } },
    ] });
  });
});
