import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import type { Env } from "../src/env";
import { HttpError } from "../src/http";
import type { TaskWithTree } from "../src/models";
import { calls, normalizeDateTime } from "../src/routes/calls";
import { fakeNode, fakeReplaceTree, project } from "./fake-task-tree";
import { action, simple } from "./task-tree-api";
import { fakeScheduler } from "./fake-scheduler";
import { rules, schedulerWithQuestion } from "./ring-support";

const scheduler = fakeScheduler();
const env = {
  CALL_SCHEDULER: scheduler.CALL_SCHEDULER,
  OPENAI_API_KEY: "k", OPENAI_MODEL: "m", ELEVENLABS_API_KEY: "k", ELEVENLABS_AGENT_ID: "agent_1", TIME_ZONE: "Asia/Tokyo",
} as unknown as Env;
const callId = "c5568d62-4833-419e-a707-620ea8b937d6";
const slidesId = "8b0a8e43-5b2f-4f7e-9a51-0d6f0d1c2a11";
const now = "2026-12-09T05:00:00.000Z";

/** 実際の通話に近い文字起こし。本人の言い方はばらつき、日時も口語で出てくる。 */
const transcript = [
  "キャラクター: テストさん、おつかれさん。今日の分、一緒に決めよか。",
  "本人: 英語プレゼンのスライド、木曜の18時に出すことになった。今日は夜に25分だけやりたい",
  "キャラクター: ほな今日は19時からスライドの見出しを25分やろか。これでええ？",
  "本人: 今日19時から始める。あと水理学のレポートが新しく出た。来週月曜締切で、2時間くらいかかりそう",
  "キャラクター: 2時間なら25分を5つやな。ゴールはどうする？",
  "本人: 演習問題3問を解いて、考察を2000字、1枚にまとめて提出",
  "本人: ちなみにゼミは毎週水曜の3限で、研究テーマは河川の土砂輸送。いまは実験データの整理をしてる",
  "本人: あと今週はバイトが多い",
].join("\n");

interface Item { id: string; call_id: string; item_group: string; title: string; detail: Record<string, unknown>; accepted: boolean | null }
interface Memory { id: string; kind: "short" | "long"; body: string; expires_at: string | null; created_at: string }

const applyArgs = z.object({
  p_item_ids: z.string().array(),
  p_tasks: z.object({
    item_id: z.string(), id: z.string(), title: z.string(), category: z.string().nullable(), due_at: z.string().nullable(),
    planned_at: z.string().nullable(), goal: z.string(), kind: z.string().nullable(), quantity: z.number().nullable(),
  }).array(),
  p_steps: z.object({ task_id: z.string(), title: z.string(), minutes: z.number(), position: z.number() }).array(),
  p_plans: z.object({
    item_id: z.string(), task_id: z.string().nullable(), task_title: z.string().nullable(), due_at: z.string().nullable(), planned_at: z.string().nullable(),
  }).array(),
  p_memories: z.object({ item_id: z.string(), kind: z.enum(["short", "long"]), body: z.string(), expires_at: z.string().nullable() }).array(),
  p_weights: z.object({ item_id: z.string(), kind: z.string(), phase_key: z.string(), multiplier: z.number(), skip: z.boolean() }).array(),
});

interface WeightRow { kind: string; phase_key: string; multiplier: number; skip: boolean; source: "call" | "actuals"; updated_at: string }

function task(id: string, title: string): TaskWithTree {
  return {
    id, category_id: null, title, goal: "", due_at: null, planned_at: null, load: "normal", status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00Z", updated_at: now, fm_task_nodes: [], completed_at: null, decompose_failed: false, fm_task_phases: [], fm_task_steps: [], fm_task_questions: [],
  };
}

/** タスク・通話の項目・記憶を持つ PostgREST の代わり。反映の関数は DB の関数と同じ書き方で動かす。 */
function fakeDb(options: {
  memories?: Memory[];
  weights?: WeightRow[];
  endedAt?: string | null;
  failRequest?: (table: string, method: string, params: URLSearchParams) => boolean;
} = {}) {
  const tasks = [task(slidesId, "英語プレゼンのスライド作成")];
  const items: Item[] = [];
  const memories: Memory[] = options.memories ?? [];
  const weights: WeightRow[] = options.weights ?? [];
  const call = { id: callId, kind: "evening", conversation_id: null, started_at: "2026-12-09T04:50:00Z", ended_at: options.endedAt ?? null, summary: "" };
  const writes: { method: string; table: string; body: unknown }[] = [];
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const table = pathname.replace("/rest/v1/", "");
    const method = init.method ?? "GET";
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (method !== "GET") writes.push({ method, table, body });
    if (options.failRequest?.(table, method, searchParams)) return Promise.resolve(new Response(null, { status: 503 }));
    const json = (value: unknown) => Promise.resolve(Response.json(value));
    switch (table) {
      case "fm_calls":
        if (method === "PATCH") Object.assign(call, body);
        return json([call]);
      case "fm_categories":
        return json([]);
      case "fm_memories":
        if (method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
        if (searchParams.has("context_kind")) return json([]);
        return json(memories.filter((memory) => memory.kind === searchParams.get("kind")?.slice(3)));
      case "fm_tasks": {
        const ids = searchParams.get("id");
        if (method === "PATCH") {
          const targets = tasks.filter((row) => ids?.includes(row.id));
          for (const target of targets) Object.assign(target, body);
          return json(targets);
        }
        if (searchParams.get("select") === "planned_at") {
          return json(tasks.flatMap((row) => (row.status === "open" && row.planned_at ? [{ planned_at: row.planned_at }] : [])));
        }
        const matching = ids ? tasks.filter((row) => ids.includes(row.id)) : tasks.filter((row) => row.status === "open");
        return json(searchParams.get("decompose_failed") === "eq.true" ? matching.filter((row) => row.decompose_failed) : matching);
      }
      case "fm_task_kind_weights": {
        const kind = searchParams.get("kind");
        return json(weights.filter(row => (kind === null || kind === `eq.${row.kind}`) && (!searchParams.has("skip") || row.skip)));
      }
      case "rpc/fm_save_task_tree":
        return json(fakeReplaceTree(tasks.find((row) => row.id === z.object({ p_task_id: z.string() }).parse(body).p_task_id), body));
      case "fm_call_items": {
        if (method === "POST") {
          const rows = z.object({ call_id: z.string(), item_group: z.string(), title: z.string(), detail: z.record(z.string(), z.unknown()) })
            .array().parse(body).map((row) => ({ ...row, id: crypto.randomUUID(), accepted: null }));
          items.push(...rows);
          return json(rows);
        }
        if (method === "DELETE") {
          items.splice(0, items.length, ...items.filter((item) => item.accepted !== null));
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        const accepted = searchParams.get("accepted");
        return json(items.filter((item) => accepted === null
          || (accepted === "is.null" ? item.accepted === null : item.accepted !== null)));
      }
      case "rpc/fm_apply_call_review": {
        const args = applyArgs.parse(body);
        const claimed = items.filter((item) => args.p_item_ids.includes(item.id) && item.accepted !== true);
        for (const created of args.p_tasks) {
          tasks.push({
            ...task(created.id, created.title), due_at: created.due_at, planned_at: created.planned_at, goal: created.goal,
            source: "call", decompose_failed: true, kind: created.kind, quantity: created.quantity,
          });
        }
        for (const step of args.p_steps) {
          const created = tasks.find(row => row.id === step.task_id);
          if (created) {
            fakeNode(created, step.title);
            project(created);
          }
        }
        for (const plan of args.p_plans) {
          const target = tasks.find((row) => row.id === plan.task_id);
          if (!target) continue;
          target.due_at = plan.due_at ?? target.due_at;
          target.planned_at = plan.planned_at ?? target.planned_at;
        }
        for (const memory of args.p_memories) {
          memories.push({ id: crypto.randomUUID(), kind: memory.kind, body: memory.body, expires_at: memory.expires_at, created_at: now });
        }
        for (const weight of args.p_weights.filter((entry) => claimed.some((item) => item.id === entry.item_id))) {
          const at = weights.findIndex((row) => row.kind === weight.kind && row.phase_key === weight.phase_key);
          if (at >= 0) weights.splice(at, 1);
          if (weight.multiplier !== 1 || weight.skip) {
            weights.push({ kind: weight.kind, phase_key: weight.phase_key, multiplier: weight.multiplier, skip: weight.skip, source: "call", updated_at: now });
          }
        }
        for (const item of claimed) item.accepted = true;
        for (const item of items) item.accepted ??= false;
        return json(items.filter((item) => args.p_item_ids.includes(item.id) && item.accepted === true).length);
      }
      default:
        return json([]);
    }
  });
  return { db, tasks, items, memories, weights, writes, call };
}

function app(db: Db) {
  return new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("db", db);
      c.set("user", { userId: "user-1", accessToken: "" });
      await next();
    })
    .route("/", calls)
    .onError((error, c) => (error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.json({ error: "internal_error" }, 500)));
}

function post(db: Db, path: string, body: object, bindings: object = env) {
  return app(db).request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, bindings);
}

function applyNewTasks(state: ReturnType<typeof fakeDb>, titles: string[]) {
  const items = titles.map((title) => ({
    id: crypto.randomUUID(), call_id: callId, title, item_group: "task", detail: { minutes: 50 }, accepted: null,
  }));
  state.items.push(...items);
  return post(state.db, `/calls/${callId}/apply`, { acceptedIds: items.map((item) => item.id) });
}

const modelRequest = z.object({
  response_format: z.object({ json_schema: z.object({ name: z.string() }) }),
  messages: z.array(z.object({ content: z.string() })),
});

type Answer = Record<string, unknown> | ((user: string) => object);

/** モデルの応答を、問い合わせの種類（抽出・木の生成）ごとに決めて返す。関数なら問い合わせの内容から作る。 */
function stubModel(answers: Record<string, Answer>) {
  const asked: { name: string; system: string; user: string }[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.includes("elevenlabs")) return Promise.resolve(new Response(null, { status: 204 }));
    const request = modelRequest.parse(JSON.parse(typeof init.body === "string" ? init.body : "{}"));
    const name = request.response_format.json_schema.name;
    const user = request.messages[1]?.content ?? "";
    asked.push({ name, system: request.messages[0]?.content ?? "", user });
    const answer = answers[name];
    const content = typeof answer === "function" ? answer(user) : answer;
    return Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] }));
  });
  return asked;
}

const blank = {
  actionCount: null, kind: null, quantity: null, weight: null, callRule: null, placementRule: null, oneOff: null, reasonLine: null,
  restMinutes: null, dueAt: null, startAt: null, category: null, goal: null, taskId: null, notedIndex: null, lasting: false,
};

const outcome = {
  summary: "英語プレゼンは木曜18時に提出。今日は19時に見出しを25分。水理学のレポートが新しく出た。",
  items: [
    // 題名は既存のタスクと違うが、id で指している。日時はオフセットが抜けている。
    { ...blank, group: "plan", title: "英語プレゼンのスライドを今日19時から25分", minutes: 25,
      dueAt: "2026-12-10T18:00", startAt: "2026-12-09T19:00:00+09:00", taskId: slidesId.toUpperCase() },
    // 通話で本人が口にした時間は分解に渡さない。
    { ...blank, group: "task", title: "水理学のレポート", kind: "report", quantity: 2000, minutes: 120, dueAt: "2026-12-14", category: "授業",
      goal: "演習問題3問を解き、考察を1枚にまとめて提出する" },
    { ...blank, group: "memory", title: "ゼミは毎週水曜3限。研究テーマは河川の土砂輸送で、いまは実験データの整理", lasting: true },
    { ...blank, group: "memory", title: "今週はバイトが多い" },
  ],
};

const tree = {
  kind: "report", goal: "資料を提出する",
  brief: simple.brief, nodes: [action("a", "下書きを書く")],
  questions: [],
};
const models = {
  decompose_task_tree: (user: string) => {
    const { kind } = z.object({ kind: z.string().nullable() }).parse(JSON.parse(user));
    return { ...tree, kind: kind ?? tree.kind };
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function calledTimes(asked: { name: string }[], name: string) {
  return asked.filter((request) => request.name === name).length;
}

describe("通話で決めた締切", () => {
  const original = "図版 A を作る";
  const title = "図版　Ａ  を作る";
  const dueAt = "2026-12-15T18:00:00+09:00";
  const startAt = "2026-12-12T11:00:00+09:00";
  const added = { ...blank, group: "task", title };
  const deadline = { ...blank, group: "plan", title, dueAt };

  it.each([
    ["締切だけの plan", [deadline], null],
    ["既存と同名の task", [{ ...added, dueAt, startAt }], startAt],
    ["task と別の締切", [added, deadline], null],
    ["ID 付きの締切と開始を含む task", [{ ...deadline, taskId: slidesId }, { ...added, startAt }], startAt],
    ["開始と締切の別々の plan", [{ ...deadline, dueAt: null, startAt }, deadline], startAt],
  ] as const)("%s を既存の1件にまとめ、承認した時にだけ更新する", async (_, extracted, planned) => {
    const { db, tasks, items, writes } = fakeDb();
    const previous = "2026-12-10T10:00:00+09:00";
    tasks[0] = { ...task(slidesId, original), planned_at: previous };
    stubModel({ call_outcome: { summary: "", items: extracted } });
    const response = await post(db, `/calls/${callId}/finish`, { transcript: "fixture" });
    expect(await response.json()).toMatchObject({ items: [{ item_group: "plan", title: original,
      detail: { taskId: slidesId, taskTitle: original, dueAt, startAt: planned } }] });
    expect(tasks).toMatchObject([{ due_at: null, planned_at: previous }]);
    const approve = () => post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) });
    expect(await (await approve()).json()).toMatchObject({ applied: 1, decomposed: 0 });
    const args = applyArgs.parse(writes.find(w => w.table === "rpc/fm_apply_call_review")?.body);
    expect(args).toMatchObject({ p_tasks: [], p_steps: [], p_plans: [{ task_id: slidesId, due_at: dueAt, planned_at: planned }] });
    expect(tasks).toMatchObject([{ id: slidesId, due_at: dueAt, planned_at: planned ?? previous }]);
  });

  it.each([
    ["抽出が2件", [deadline, added], []],
    ["締切がメモだけ", [added], [deadline]],
    ["新規がメモだけ", [deadline], [added]],
    ["新規がメモだけで開始と締切も別々", [deadline, { ...deadline, dueAt: null, startAt }], [added]],
  ] as const)("新しい作業は締切と一緒に1件だけ作る（%s）", async (_, extracted, noted) => {
    const { db, items, tasks } = fakeDb();
    stubModel({ call_outcome: { summary: "", items: extracted }, ...models });
    await post(db, `/calls/${callId}/finish`, { transcript: "fixture", noted });
    expect(items).toMatchObject([{ item_group: "task", title, detail: { dueAt, startAt: extracted.find(item => item.startAt)?.startAt ?? null } }]);
    expect((await post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) })).status).toBe(200);
    expect(tasks).toMatchObject([{ id: slidesId, due_at: null }, { title, due_at: dueAt }]);
  });

  it.each([
    ["同名が複数", [added, deadline], original],
    ["期限が競合", [deadline, { ...deadline, dueAt: startAt }], "別の作業"],
    ["ID と題名が不一致", [{ ...deadline, taskId: slidesId }], "別の作業"],
    ["知らない ID", [{ ...deadline, taskId: crypto.randomUUID() }], "別の作業"],
    ["部分一致のみ", [{ ...deadline, title: "図版" }], "別の作業"],
  ] as const)("対象が決まらない締切を確認に残し、追加も変更もしない（%s）", async (_, extracted, first) => {
    const { db, tasks, items, writes } = fakeDb();
    tasks[0] = task(slidesId, first);
    tasks.push(task(crypto.randomUUID(), title));
    stubModel({ call_outcome: { summary: "", items: extracted } });
    await post(db, `/calls/${callId}/finish`, { transcript: "fixture" });
    const expected = extracted.filter(item => item.dueAt).map(item =>
      ({ item_group: "plan", detail: { taskId: null, taskTitle: null, dueAt: item.dueAt } }));
    expect(items).toMatchObject(expected);
    const oldClient = await post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) });
    expect(oldClient.status).toBe(409);
    expect(writes.some(w => w.table === "rpc/fm_apply_call_review")).toBe(false);
    expect((await post(db, `/calls/${callId}/apply`, { acceptedIds: [] })).status).toBe(200);
    expect(tasks).toMatchObject([{ due_at: null }, { due_at: null }]);
  });

  it.each(["id", "completed"] as const)("同名でも明示した ID と未完了の範囲を守る（%s）", async mode => {
    const { db, items, tasks } = fakeDb();
    tasks[0] = task(slidesId, original);
    tasks.push({ ...task(crypto.randomUUID(), title), completed_at: mode === "completed" ? now : null });
    const taskId = mode === "id" ? slidesId.toUpperCase() : null;
    stubModel({ call_outcome: { summary: "", items: [{ ...deadline, taskId }] } });
    await post(db, `/calls/${callId}/finish`, { transcript: "fixture" });
    expect(items).toMatchObject([{ item_group: "plan", detail: { taskId: slidesId, dueAt } }]);
    expect((await post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) })).status).toBe(200);
    expect(tasks).toMatchObject([{ due_at: dueAt }, { due_at: null }]);
  });

  it("同名の作業が複数なら番号のないメモの締切を別の変更に結び付けず、確認に残す", async () => {
    const { db, tasks, items } = fakeDb();
    tasks[0] = task(slidesId, original);
    tasks.push(task(crypto.randomUUID(), title));
    stubModel({ call_outcome: { summary: "", items: [{ ...deadline, taskId: slidesId, dueAt: null, startAt }] } });
    await post(db, `/calls/${callId}/finish`, { noted: [deadline] });
    expect(items).toMatchObject([
      { item_group: "plan", detail: { taskId: slidesId, startAt, dueAt: null } },
      { item_group: "plan", detail: { taskId: null, taskTitle: null, dueAt } },
    ]);
  });

  it("日時が含まれても対象不明の締切を隠さず、単発予定になりうる題名は保存しない", async () => {
    const { db, items, writes } = fakeDb();
    const name = "非公開の項目";
    stubModel({ call_outcome: { summary: "", items: [{ ...deadline, title: name }] } });
    await post(db, `/calls/${callId}/finish`, { transcript: ["本人:", name, "明日18時"].join(" ") });
    expect(items).toMatchObject([{ item_group: "plan", detail: { taskId: null, taskTitle: null, dueAt } }]);
    expect(JSON.stringify(writes)).not.toContain(name);
  });

  it("番号のないメモの締切を、別々に抽出された同じ作業と開始に補う", async () => {
    const { db, items, tasks } = fakeDb();
    tasks[0] = task(slidesId, original);
    stubModel({ call_outcome: { summary: "", items: [added, { ...deadline, dueAt: null, startAt }] } });
    await post(db, `/calls/${callId}/finish`, { noted: [deadline] });
    expect(items).toMatchObject([{ item_group: "plan", detail: { taskId: slidesId, dueAt, startAt } }]);
  });

  it("読めない締切は内容を保存せず、締切なしのタスクとして反映しない", async () => {
    const { db, items, writes } = fakeDb();
    const invalid = "2026-02-30";
    stubModel({ call_outcome: { summary: "", items: [{ ...added, notedIndex: 0 }] } });
    await post(db, `/calls/${callId}/finish`, { noted: [{ ...added, dueAt: invalid }] });
    expect(items).toMatchObject([{ item_group: "task", detail: { dueAt: null, invalidDue: true } }]);
    expect(JSON.stringify(writes)).not.toContain(invalid);
    expect((await post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) })).status).toBe(409);
  });
});

describe("通話で合意した開始時刻", () => {
  const today = "2026-12-09T15:00:00+09:00";
  const tomorrow = "2026-12-10T10:00:00+09:00";
  const existing = { ...blank, group: "plan", title: "英語プレゼンのスライド作成", startAt: today };
  const added = { ...blank, group: "task", title: "図版を作る", dueAt: "2026-12-11", minutes: 60, notedIndex: 0 };
  const agreement = { ...blank, group: "plan", title: added.title, startAt: tomorrow, minutes: 25, notedIndex: 1 };
  const noted = [{ group: "task", title: added.title, dueAt: added.dueAt },
    { group: "plan", title: added.title, startAt: "2026-12-10 10:00" }];
  const input = { noted, supportsOneOffPlans: true,
    transcript: "本人: 今日15時から英語プレゼンのスライド作成。\n本人: 新しく図版を作る。締切は12月11日。明日10時からやる。" };

  it.each([
    ["タスクに開始を含む", [{ ...added, startAt: tomorrow }]],
    ["開始が別の計画に分かれた", [agreement, added]],
    ["開始がメモだけにある", [added]],
    ["新規タスクがメモだけにある", [agreement]],
  ] as const)("既存と新規を各1件で承認し、5分後の着信を置く（%s）", async (_, extracted) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const { object, alarmAt } = await schedulerWithQuestion(env);
    const bindings = { ...env, CALL_SCHEDULER: { idFromName: () => "user-1", get: () => object } };
    await object.setRules(rules({ morningMinutes: null }));
    const { db, tasks, items, writes } = fakeDb();
    const asked = stubModel({ call_outcome: { summary: "", items: [existing, ...extracted] }, ...models });
    const finish = await post(db, `/calls/${callId}/finish`, input, bindings);
    expect(finish.status).toBe(200);
    expect(await finish.json()).toMatchObject({ items });
    expect(asked[0]?.system).toMatch(/新しいやること.*task 自身の startAt.*別の plan を作らない/u);
    expect(items).toMatchObject([
      { item_group: "plan", detail: { taskId: slidesId, taskTitle: existing.title, startAt: today } },
      { item_group: "task", title: added.title, detail: { minutes: null,
        dueAt: "2026-12-11T14:59:00.000Z", taskId: null } },
    ]);
    expect(Date.parse(String(items[1]?.detail.startAt))).toBe(Date.parse(tomorrow));
    expect(tasks).toMatchObject([{ planned_at: null }]);
    expect(alarmAt()).toBeNull();
    const approve = () => post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) }, bindings);
    const applied = await approve();
    expect(await applied.json()).toMatchObject({ applied: 2, decomposed: 1 });
    const args = applyArgs.parse(writes.find(w => w.table === "rpc/fm_apply_call_review")?.body);
    expect(args.p_plans).toMatchObject([{ task_id: slidesId, planned_at: today }]);
    expect(args.p_tasks).toMatchObject([{ title: added.title, planned_at: items[1]?.detail.startAt }]);
    expect(tasks).toMatchObject([{ id: slidesId, planned_at: today }, { title: added.title, planned_at: items[1]?.detail.startAt }]);
    expect(await object.scheduled()).toEqual([
      { at: "2026-12-09T06:05:00.000Z", kind: "nudge" }, { at: "2026-12-10T01:05:00.000Z", kind: "nudge" },
    ]);
    clock.mockReturnValue(Date.parse(today) - 30 * 60_000);
    await object.focusStarted(Date.now());
    await object.setRules(rules({ morningMinutes: null }));
    expect(await (await approve()).json()).toMatchObject({ applied: 2, decomposed: 0 });
    expect(tasks).toHaveLength(2);
    expect(alarmAt()).toBe(Date.parse(tomorrow) + 5 * 60_000);
    clock.mockReturnValue(Date.parse(tomorrow) + 4 * 60_000);
    await object.focusStarted(Date.now());
    expect(await object.scheduled()).toEqual([]);
  });

  it("新規タスクを見送ると、分かれていた開始時刻も反映しない", async () => {
    const { db, items, tasks } = fakeDb();
    stubModel({ call_outcome: { summary: "", items: [added, agreement] } });
    expect((await post(db, `/calls/${callId}/finish`, { ...input, transcript: "本人: 明日10時からやる" })).status).toBe(200);
    expect(items).toMatchObject([{ item_group: "task", detail: { startAt: tomorrow } }]);
    expect((await post(db, `/calls/${callId}/apply`, { acceptedIds: [] })).status).toBe(200);
    expect(tasks).toMatchObject([{ id: slidesId, planned_at: null }]);
    expect(scheduler.agreed.at(-1)).toEqual([]);
  });

  it.each(["2026-12-10", "2026-12-10 25:00"])("開始に時刻のない日付や範囲外の時刻を使わない（%s）", async startAt => {
    const { db, items } = fakeDb();
    stubModel({ call_outcome: { summary: "", items: [{ ...added, startAt }] } });
    await post(db, `/calls/${callId}/finish`, { noted: [{ group: "task", title: added.title, startAt }] });
    expect(items).toMatchObject([{ item_group: "task", detail: { startAt: null, dueAt: "2026-12-11T14:59:00.000Z" } }]);
  });

  const otherId = crypto.randomUUID();
  it.each([
    ["同名の未完了が複数", existing.title, existing, []],
    ["題名が部分一致", "別の作業", { ...existing, title: "英語プレゼン" }, []],
    ["同名の新規が複数", "別の作業", { ...existing, title: added.title }, [added, added]],
    ["IDと題名が別のタスク", "別の作業", { ...existing, taskId: otherId }, []],
  ] as const)("%sなら合意を推測で書き込まない",
    async (_, title, plan, extra) => {
      const { db, tasks, items, writes } = fakeDb();
      tasks.push(task(otherId, title));
      stubModel({ call_outcome: { summary: "", items: [...extra, plan] }, ...models });
      const response = await post(db, `/calls/${callId}/finish`, { transcript: "本人: 今日15時でいい" });
      expect(await response.json()).toMatchObject({ items: [...extra.map(() => ({ item_group: "task" })),
        { item_group: "plan", detail: { taskId: null, taskTitle: null, startAt: today } }] });
      expect((await post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) })).status).toBe(200);
      expect(applyArgs.parse(writes.find(w => w.table === "rpc/fm_apply_call_review")?.body).p_plans).toEqual([]);
      expect(tasks.every(row => row.planned_at === null)).toBe(true);
    },
  );
});

describe("通話の内容をタスクと計画に反映する", () => {
  it("題名が違っても id で既存タスクの締切と今日の開始時刻を動かし、新しいタスクは木まで作る", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const asked = stubModel({ call_outcome: outcome, ...models });
    const { db, tasks, memories } = fakeDb();

    const finished = await post(db, `/calls/${callId}/finish`, { conversationId: "conv_1", transcript });
    expect(finished.status).toBe(200);
    const body = z.object({ items: z.object({ id: z.string(), item_group: z.string(), detail: z.record(z.string(), z.unknown()) }).array() })
      .parse(await finished.json());
    expect(body.items.map((item) => item.item_group)).toEqual(["plan", "task", "memory", "memory"]);
    expect(body.items[0]?.detail).toMatchObject({
      taskId: slidesId, taskTitle: "英語プレゼンのスライド作成", dueAt: "2026-12-10T09:00:00.000Z", startAt: "2026-12-09T19:00:00+09:00",
    });
    expect(body.items[1]?.detail).toMatchObject({ dueAt: "2026-12-14T14:59:00.000Z", minutes: null, actionCount: null, kind: "problemset", quantity: 3 });
    const extraction = asked.find((request) => request.name === "call_outcome");
    expect(extraction?.system).toContain(`"id":"${slidesId}"`);
    expect(extraction?.system).toContain("いまの日時: 2026-12-09T14:00:00+09:00");

    const applied = await post(db, `/calls/${callId}/apply`, { acceptedIds: body.items.map((item) => item.id) });
    expect(await applied.json()).toEqual({ applied: 4, decomposed: 1, decomposeFailed: [] });

    const slides = tasks.find((row) => row.id === slidesId);
    expect(slides).toMatchObject({ due_at: "2026-12-10T09:00:00.000Z", planned_at: "2026-12-09T19:00:00+09:00" });
    expect(scheduler.agreed.at(-1)).toEqual([Date.parse("2026-12-09T19:00:00+09:00")]);
    const report = tasks.find((row) => row.title === "水理学のレポート");
    expect(report).toMatchObject({
      due_at: "2026-12-14T14:59:00.000Z", goal: "演習問題3問を解き、考察（2000字）を1枚にまとめて提出する", kind: "problemset", quantity: 3,
      decompose_failed: false,
    });
    expect(report?.estimate_minutes).toBeUndefined();
    expect(report?.fm_task_nodes).toMatchObject([{ title: "下書きを書く", is_action: true }]);
    expect(report?.fm_task_steps).toMatchObject([{ id: report?.fm_task_nodes[0]?.id, title: "下書きを書く", minutes: 25 }]);
    expect(memories.map((memory) => `${memory.kind}:${memory.body}`)).toEqual([
      "long:ゼミは毎週水曜3限。研究テーマは河川の土砂輸送で、いまは実験データの整理",
      "short:今週はバイトが多い",
    ]);

    expect(calledTimes(asked, "decompose_task_tree")).toBe(1);
    const sent = asked.find(request => request.name === "decompose_task_tree");
    expect(JSON.parse(sent?.user ?? "{}")).toEqual({
      title: "水理学のレポート", goal: "演習問題3問を解き、考察（2000字）を1枚にまとめて提出する",
      kind: "problemset", quantity: 3, phases: expect.any(Array) as unknown[],
    });
    expect(sent?.user).not.toMatch(/土砂輸送|バイト|minutes|scale|load|memory|memories|category|dueAt/);
  });

  it.each([null, 100, 160, 180, 200, 330, 600])("通話の申告 %s 分や本人・実績の倍率は木に使わない", async minutes => {
    const state = fakeDb({ weights: [
      { kind: "slides", phase_key: "*", multiplier: 1.5, skip: false, source: "call", updated_at: now },
      { kind: "slides", phase_key: "@actuals", multiplier: 2, skip: false, source: "actuals", updated_at: now },
    ] });
    const asked = stubModel(models);
    const item = { id: crypto.randomUUID(), call_id: callId, item_group: "task", title: "スライド", detail: { minutes, kind: "slides", quantity: 20 }, accepted: null };
    state.items.push(item);
    const response = await post(state.db, `/calls/${callId}/apply`, { acceptedIds: [item.id] });
    expect(await response.json()).toMatchObject({ decomposed: 1 });
    const created = state.tasks.find(row => row.source === "call");
    expect(created).toMatchObject({ kind: "slides", quantity: 20 });
    expect(created?.estimate_minutes).toBeUndefined();
    expect(asked.map(request => request.name)).toEqual(["decompose_task_tree"]);
    expect(asked[0]?.user).not.toMatch(/minutes|multiplier|actuals|scale|所要時間/iu);
    expect(applyArgs.parse(state.writes[0]?.body).p_steps).toMatchObject([{ title: "スライド", minutes: 25 }]);
  });

  it.each([
    { title: "力学のレポート", goal: "演習問題10問のうち3問を解いて考察を2000字書く", guessed: "report", amount: 2000,
      kind: "problemset", quantity: 3, step: "解く3問に印を付ける" },
    { title: "YouTubeに投稿する動画の字幕だけ直す", goal: "1本の字幕の修正が終わる", guessed: "youtube", amount: 1,
      kind: "youtube", quantity: 1, step: "指定された字幕を直す" },
  ])("$title の用途や全体量は、本人の確認から承認後の工程まで取り違えない", async ({ title, goal, guessed, amount, kind, quantity, step }) => {
    const { db, tasks } = fakeDb();
    const asked = stubModel({
      call_outcome: { summary: title, items: [{ ...blank, group: "task", title, goal, kind: guessed, quantity: amount }] },
      decompose_task_tree: { ...tree, kind, goal, nodes: [{ ...tree.nodes[0], title: step }] },
    });
    const finished = await post(db, `/calls/${callId}/finish`, { conversationId: "conv_1", transcript: "本人: " + title + "。" + goal });
    const { items } = z.object({ items: z.object({ id: z.uuid(), detail: z.record(z.string(), z.unknown()) }).array() })
      .parse(await finished.json());
    expect(items.map(item => item.detail)).toMatchObject([{ kind, quantity }]);
    if (guessed !== kind) expect(items[0]?.detail.summaryFromApproval).toBe(true);
    const applied = await post(db, `/calls/${callId}/apply`, { acceptedIds: items.map(item => item.id) });
    expect(await applied.json()).toMatchObject({ applied: 1, decomposed: 1 });
    expect(tasks.find(t => t.source === "call")).toMatchObject({
      kind, quantity, planned_at: null, due_at: null, fm_task_nodes: [{ title: step }],
    });
    if (kind === "youtube") {
      const request = asked.find(r => r.name === "decompose_task_tree");
      expect(z.object({ phases: z.object({ key: z.string() }).array() }).parse(JSON.parse(request?.user ?? "{}")).phases)
        .toEqual([{ key: "telop" }]);
    }
  });

  it("種類がないときも一度の問い合わせで木と種類を決め、量を捏造しない", async () => {
    const state = fakeDb();
    const asked = stubModel({ decompose_task_tree: { ...tree, nodes: [
      { key: "g", parentKey: null, title: "下書き", doneCriteria: "草稿がある", isAction: false, phaseKey: "draft", work: null },
      { ...tree.nodes[0], parentKey: "g" },
    ] } });
    const response = await applyNewTasks(state, ["水理学のレポートの下書き"]);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 1, decomposeFailed: [] });
    expect(state.tasks.find(row => row.source === "call")).toMatchObject({
      kind: "report", quantity: null, decompose_failed: false, fm_task_nodes: [{ phase_key: "draft" }, { phase_key: null }],
    });
    expect(asked[0]?.user).toContain('"key":"draft"');
    expect(asked.map(request => request.name)).toEqual(["decompose_task_tree"]);
  });

  it("レポートの中身が不明ならモデルが文章と決めても共通の準備と一問だけを保存する", async () => {
    const state = fakeDb();
    const asked = stubModel(models);
    const response = await applyNewTasks(state, ["材料学のレポート"]);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 1, decomposeFailed: [] });
    const created = state.tasks.find(row => row.source === "call");
    expect(created).toMatchObject({ kind: null, quantity: null, planned_at: null, decompose_failed: false });
    expect(created?.fm_task_nodes[0]).toMatchObject({ title: "課題文で必要な回答と提出方法を確認する", minutes_source: "table" });
    expect(asked.map(request => request.name)).toEqual(["decompose_task_tree"]);
    expect(state.writes.find(write => write.table === "fm_task_questions")?.body).toMatchObject([
      { question: "どんなレポート？", options: ["設問を解く", "実験と考察", "文章で論じる"] },
    ]);
  });

  it("出力の形が2回とも違うときは、互換の一歩と失敗の印を残す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fakeDb();
    const asked = stubModel({ decompose_task_tree: { kind: "unknown" } });
    const response = await applyNewTasks(state, ["水理学のレポート"]);
    const saved = state.tasks.find((row) => row.source === "call");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [saved?.id] });
    expect(saved?.decompose_failed).toBe(true);
    expect(saved?.fm_task_steps.map((step) => step.minutes)).toEqual([25]);
    expect(asked.map((request) => request.name)).toEqual(["decompose_task_tree", "decompose_task_tree"]);
  });

  it("通話で決めた工程の省略を同時に登録したタスクの木に反映する", async () => {
    const state = fakeDb();
    const asked = stubModel(models);
    const item = (item_group: string, title: string, detail: Record<string, unknown>) => ({ id: crypto.randomUUID(), call_id: callId, item_group, title, detail, accepted: null });
    const weight = { kind: "slides", phaseKey: "material", change: "skip", multiplier: 1, skip: true };
    const items = [
      item("task", "スライド", { kind: "slides", quantity: 20 }),
      item("memory", "『スライド作成』の『素材を集める』を省略する", { weight }),
      item("memory", "朝は図書館", { lasting: true }),
    ];
    state.items.push(...items);
    const response = await post(state.db, `/calls/${callId}/apply`, { acceptedIds: items.map((entry) => entry.id) });
    expect(await response.json()).toEqual({ applied: 3, decomposed: 1, decomposeFailed: [] });
    expect(state.weights).toMatchObject([{ kind: "slides", phase_key: "material", multiplier: 1, skip: true, source: "call" }]);
    expect(state.memories.map((memory) => memory.body)).toEqual(["朝は図書館"]);
    expect(asked[0]?.user).toContain("outline");
    expect(asked[0]?.user).not.toContain("material");
    expect(asked[0]?.user).not.toContain("図書館");
  });

  it("restore は重みの行を消し、やり直しの反映では消した行を書き戻さない", async () => {
    const state = fakeDb({ weights: [{ kind: "slides", phase_key: "material", multiplier: 0.5, skip: true, source: "call", updated_at: now }] });
    const restore = {
      id: crypto.randomUUID(), call_id: callId, item_group: "memory", title: "『スライド作成』の『素材を集める』を基準に戻す", accepted: null,
      detail: { weight: { kind: "slides", phaseKey: "material", change: "restore", multiplier: 1, skip: false } },
    };
    state.items.push(restore);
    const ids = { acceptedIds: [restore.id] };
    expect(await (await post(state.db, `/calls/${callId}/apply`, ids)).json()).toMatchObject({ applied: 1 });
    expect(state.weights).toEqual([]);

    // 本人が設定で別の重みを入れたあとに、応答を受け取れなかった端末が同じ反映を送り直す。
    state.weights.push({ kind: "slides", phase_key: "material", multiplier: 2, skip: false, source: "call", updated_at: now });
    expect(await (await post(state.db, `/calls/${callId}/apply`, ids)).json()).toMatchObject({ applied: 1 });
    expect(state.weights).toMatchObject([{ multiplier: 2 }]);
    expect(state.memories).toEqual([]);
  });

  it("文字起こしは応答にも DB にも残さない", async () => {
    stubModel({ call_outcome: outcome, ...models });
    const { db, writes } = fakeDb();
    const response = await post(db, `/calls/${callId}/finish`, { conversationId: "conv_1", transcript });
    const text = await response.text();
    expect(text).not.toContain("木曜の18時に出す");
    expect(z.object({ transcript: z.string() }).parse(JSON.parse(text)).transcript).toBe("");
    for (const write of writes) expect(JSON.stringify(write.body)).not.toContain("木曜の18時に出す");
  });

  it("文字起こしをログに出さない（抽出が失敗したときも）", async () => {
    const logs = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log"), vi.spyOn(console, "info")]
      .map((spy) => spy.mockImplementation(() => undefined));
    vi.stubGlobal("fetch", (url: string) => Promise.resolve(url.includes("elevenlabs")
      ? new Response(null, { status: 500 })
      : Response.json({ choices: [{ message: { content: transcript } }] })));
    const { db } = fakeDb();
    const response = await post(db, `/calls/${callId}/finish`, { conversationId: "conv_1", transcript });
    expect(response.status).toBe(502);
    for (const spy of logs) {
      for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain("木曜");
    }
  });

  it("既存タスクの id を指した task は、新しいタスクを作らずに置き直しにする", async () => {
    const duplicate = { ...blank, group: "task", title: "英語プレゼンのスライド", dueAt: "2026-12-11T09:00:00+09:00", taskId: slidesId };
    stubModel({ call_outcome: { summary: "s", items: [duplicate] } });
    const { db } = fakeDb();
    const response = await post(db, `/calls/${callId}/finish`, { transcript: "本人: 英語プレゼンのスライドの締切は12月11日9時" });
    expect(await response.json()).toMatchObject({
      items: [{ item_group: "plan", detail: { taskId: slidesId, taskTitle: "英語プレゼンのスライド作成", dueAt: "2026-12-11T09:00:00+09:00" } }],
    });
  });

  it("知らない id は既存タスクとして扱わない", async () => {
    const unknown = { ...blank, group: "plan", title: "どこかの締切", dueAt: "2026-12-11T09:00:00+09:00", taskId: crypto.randomUUID() };
    stubModel({ call_outcome: { summary: "s", items: [unknown] } });
    const { db } = fakeDb();
    const response = await post(db, `/calls/${callId}/finish`, { transcript });
    expect(await response.json()).toMatchObject({ items: [{ item_group: "plan", detail: { taskId: null, taskTitle: null } }] });
  });

  it("通話中のメモと同じ内容を番号で指した項目は、言い換えていても1行にまとめる", async () => {
    const reworded = { ...blank, group: "task", title: "水理学のレポートを仕上げる", minutes: 120, notedIndex: 0 };
    stubModel({ call_outcome: { summary: "s", items: [reworded] } });
    const { db } = fakeDb();
    const response = await post(db, `/calls/${callId}/finish`, { transcript, noted: [{ group: "task", title: "水理学レポート" }] });
    const body = z.object({ items: z.object({ title: z.string() }).array() }).parse(await response.json());
    expect(body.items.map((item) => item.title)).toEqual(["水理学のレポートを仕上げる"]);
  });

  it("最初に分けられなかったタスクだけが失敗として残り、成功した分を数える", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fakeDb();
    const asked = stubModel({
      ...models,
      decompose_task_tree: (user: string) => (z.object({ title: z.string() }).parse(JSON.parse(user)).title === "考察を書く" ? { kind: "unknown" } : tree),
    });
    const response = await applyNewTasks(state, ["資料を読む", "考察を書く"]);
    const succeeded = state.tasks.find((row) => row.title === "資料を読む");
    const failed = state.tasks.find((row) => row.title === "考察を書く");
    expect(await response.json()).toEqual({ applied: 2, decomposed: 1, decomposeFailed: [failed?.id] });
    expect(succeeded?.decompose_failed).toBe(false);
    expect(failed?.decompose_failed).toBe(true);
    expect(calledTimes(asked, "decompose_task_tree")).toBe(3);
  });

  it("木の応答待ちに apply を再送しても、タイムアウト後も、作成時の印が残る", async () => {
    const state = fakeDb();
    const deadline = new DOMException("model deadline", "TimeoutError");
    const first = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(first.signal);
    const fetchModel = vi.fn((_url: string, { signal }: RequestInit) => {
      if (!signal) throw new Error("モデルへの問い合わせに signal がない");
      signal.throwIfAborted();
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => { reject(deadline); }, { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchModel);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const applying = applyNewTasks(state, ["資料を読む"]);
    await vi.waitFor(() => { expect(fetchModel).toHaveBeenCalledTimes(1); });
    const saved = state.tasks.find((row) => row.source === "call");
    expect(saved?.decompose_failed).toBe(true);
    const retry = await post(state.db, `/calls/${callId}/apply`, { acceptedIds: state.items.map((item) => item.id) });
    expect(await retry.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [] });
    expect(state.tasks.filter((row) => row.source === "call")).toEqual([saved]);
    expect(saved?.decompose_failed).toBe(true);

    first.abort(deadline);
    expect(await (await applying).json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [saved?.id] });
    expect(timeout.mock.calls).toEqual([[25_000], [3000]]);
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(saved?.decompose_failed).toBe(true);
  });

  it("計画の保存が失敗したら、25分の歩と印を残して失敗に数える", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fakeDb({ failRequest: (table) => table === "rpc/fm_save_task_tree" });
    stubModel(models);
    const response = await applyNewTasks(state, ["資料を読む"]);
    const saved = state.tasks.find((row) => row.source === "call");
    expect(await response.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [saved?.id] });
    expect(saved?.decompose_failed).toBe(true);
    expect(saved?.fm_task_phases).toEqual([]);
  });

  it("モデルの応答待ちに別のリクエストが分け直したタスクには、失敗の印を戻さない", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fakeDb();
    stubModel({
      decompose_task_tree: () => {
        const saved = state.tasks.find((row) => row.source === "call");
        if (saved?.decompose_failed) {
          fakeReplaceTree(saved, {
            p_task_id: saved.id, p_expected_done_ids: [], p_expected_updated_at: saved.updated_at,
            p_kind: "report", p_quantity: 1, p_goal: "別の分け方",
            p_nodes: [{ key: "a", parent_key: null, parent_id: null, title: "下書きを書く", done_criteria: null, is_action: true, phase_key: null }],
          });
        }
        return { kind: "unknown" };
      },
    });

    const response = await applyNewTasks(state, ["資料を読む"]);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [] });
    const saved = state.tasks.find((row) => row.source === "call");
    expect(saved?.decompose_failed).toBe(false);
    expect(saved?.fm_task_steps.map((step) => step.title)).toEqual(["下書きを書く"]);
  });

  it("失敗の印を読み直せなくても作成時の印と失敗した ID が残り、取得失敗をログに残す", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fakeDb({
      failRequest: (table, method, params) => table === "fm_tasks" && method === "GET" && params.get("decompose_failed") === "eq.true",
    });
    stubModel({ decompose_task_tree: { kind: "unknown" } });
    const response = await applyNewTasks(state, ["資料を読む"]);
    const saved = state.tasks.find((row) => row.source === "call");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [saved?.id] });
    expect(saved?.decompose_failed).toBe(true);
    expect(log).toHaveBeenCalledWith("PostgREST", "fm_tasks", 503);
    expect(log).toHaveBeenCalledWith("PostgREST", "decompose_failed_read", 0);
  });

  it("タスクを読めなくても反映は成功し、作成した全タスクに印が残る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = fakeDb({ failRequest: (name, method) => name === "fm_tasks" && method === "GET" });
    const asked = stubModel({});
    const response = await applyNewTasks(state, ["資料を読む", "考察を書く"]);
    const saved = state.tasks.filter((row) => row.source === "call");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: 2, decomposed: 0, decomposeFailed: saved.map((row) => row.id) });
    expect(saved.map((row) => row.decompose_failed)).toEqual([true, true]);
    expect(asked).toHaveLength(0);
  });

  it("新しいタスクがない反映では分解を呼ばず空の失敗リストを返す", async () => {
    const state = fakeDb();
    const asked = stubModel({});
    const id = crypto.randomUUID();
    state.items.push({ id, call_id: callId, item_group: "memory", title: "資料は図書館にある", detail: {}, accepted: null });
    const response = await post(state.db, `/calls/${callId}/apply`, { acceptedIds: [id] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [] });
    expect(asked).toHaveLength(0);
  });

  it("同時反映でもう一方がタスクを作った場合、記憶の取得に失敗しても未作成の ID を返さない", async () => {
    const state = fakeDb({ failRequest: (table, method) => table === "fm_memories" && method === "GET" });
    vi.spyOn(state.db, "rpc").mockResolvedValueOnce(1);
    const response = await applyNewTasks(state, ["資料を読む"]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: 1, decomposed: 0, decomposeFailed: [] });
  });

  it("確かめていない項目を、通話ごとにあとから返す", async () => {
    stubModel({ call_outcome: outcome });
    const { db } = fakeDb();
    await post(db, `/calls/${callId}/finish`, { transcript });
    const response = await app(db).request("/calls/pending", {}, env);
    const body = z.object({ calls: z.object({ call: z.object({ id: z.string() }), items: z.object({ title: z.string() }).array() }).array() })
      .parse(await response.json());
    expect(body.calls).toHaveLength(1);
    expect(body.calls[0]?.call.id).toBe(callId);
    expect(body.calls[0]?.items).toHaveLength(4);
  });
});

describe("日時の形をそろえる", () => {
  it.each([
    ["2026-12-10T18:00:00+09:00", "2026-12-10T18:00:00+09:00"],
    ["2026-12-10T09:00:00Z", "2026-12-10T09:00:00Z"],
    ["2026-12-10T18:00", "2026-12-10T09:00:00.000Z"],
    ["2026-12-10 18:00:00", "2026-12-10T09:00:00.000Z"],
    ["2026-12-10", "2026-12-10T14:59:00.000Z"],
    ["２０２６-１２-１０　１８：００", "2026-12-10T09:00:00.000Z"],
    ["2026-12-10 18:00+09:00", "2026-12-10T18:00:00+09:00"],
    ["2026-02-30", null],
    ["2026-12-10 25:00", null],
    ["木曜の18時", null],
    ["12/10", null],
    ["2026-13-45T99:00:00+09:00", null],
    [null, null],
  ])("%s → %s", (value, expected) => {
    expect(normalizeDateTime(value, "Asia/Tokyo")).toBe(expected);
  });
});
