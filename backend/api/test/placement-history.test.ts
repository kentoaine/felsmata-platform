import { addDays } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallSlotContext } from "../src/call-slots";
import type { DayPlan } from "../src/day-plan";
import { fakeScheduler } from "./fake-scheduler";
import { fakeDb, request, userId } from "./group-request";

const today = "2026-12-07";
const at = (day: string, time: string) => `${day}T${time}:00+09:00`;
const now = at(today, "09:00");
const taskId = crypto.randomUUID();
const stepId = crypto.randomUUID();
const task = {
  id: taskId, title: "原稿", goal: "", load: "heavy", status: "open", source: "manual", category_id: null,
  due_at: null, created_at: now, completed_at: null, decompose_failed: false,
  fm_task_steps: [{ id: stepId, task_id: taskId, title: "構成", minutes: 25, position: 0, done_at: null }],
};
const profile = {
  user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
  morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
};

function setup(count = 8) {
  const memories: object[] = [];
  const days = Array.from({ length: count }, (_, i) => addDays(today, i === 7 ? -28 : -1 - i));
  const placements = days.flatMap((day, i) => [
    { plan_date: day, first_placed_at: at(day, "13:00"), placed_at: at(day, "16:00"), load: "heavy",
      outcome: i === 0 ? "pending" : "missed", done_at: null, place_kind: null, place_name: null },
    { plan_date: day, first_placed_at: at(day, "15:00"), placed_at: at(day, "10:00"), load: "heavy",
      outcome: "done", done_at: at(day, "10:25"), place_kind: null, place_name: null },
  ]);
  const sessions = days.flatMap((day) => ["14:30", "14:00", "13:30"].map((clock) => ({
    started_at: at(day, clock), ended_at: new Date(Date.parse(at(day, clock)) + 25 * 60_000).toISOString(),
    planned_minutes: 25, paused_seconds: null,
  })));
  const levels = days.map((day) => ({ day, level: "steady" }));
  const reads: URL[] = [];
  const writes: string[] = [];
  const records: unknown[] = [];
  const failure = new Set<string>();
  fakeDb().mockImplementation((url, init) => {
    if (url.origin === "https://api.elevenlabs.io") return Response.json({ token: "" });
    const resource = url.pathname.replace("/rest/v1/", "");
    const query = url.searchParams;
    if (init.method === "GET") {
      reads.push(url);
      if (failure.has(resource) || (query.get("context_kind") === "in.(time,place)" && failure.has("time"))) {
        return new Response(null, { status: 503 });
      }
      const offset = Number(query.get("offset"));
      const end = offset + Number(query.get("limit"));
      if (resource === "fm_profiles") return Response.json([profile]);
      if (resource === "fm_tasks") return Response.json([task]);
      if (resource === "fm_memories" && query.has("context_kind")) return Response.json(memories.slice(offset, end));
      if (resource === "fm_placements") return Response.json(placements.filter((row) => row.outcome !== "pending").slice(offset, end));
      if (resource === "fm_focus_sessions") return Response.json(sessions.slice(offset, end));
      if (resource === "fm_condition_daily") return Response.json(query.get("day") === `eq.${today}`
        ? [{ day: today, level: "steady", score: 60 }] : levels);
      return Response.json([]);
    }
    writes.push(resource);
    if (resource === "fm_placements" && init.method === "PATCH") {
      for (const row of placements) if (row.outcome === "pending") row.outcome = "missed";
      return Response.json([]);
    }
    if ((resource === "rpc/fm_record_placements" || resource === "rpc/fm_replace_day_assignments") && typeof init.body === "string") {
      records.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (resource === "fm_calls") return Response.json([{
      id: crypto.randomUUID(), kind: "morning", conversation_id: null, started_at: now, ended_at: null, summary: "",
    }]);
    throw new Error("unexpected_write");
  });
  const queries = (table: string) => reads.filter((url) => url.pathname.endsWith(`/${table}`)).map((url) => url.searchParams);
  const getPlan = async () => {
    const response = await request("POST", "/v1/plan/today", { now, events: [] });
    expect(response.status).toBe(200);
    return response.json<DayPlan>();
  };
  return { placements, sessions, levels, queries, getPlan, writes, records, failure, memories };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("直近28計画日の履歴を使う朝の案", () => {
  it("通話の道具には今日も明日も、本人が全作業を避ける時間帯を除いた空きを渡す", async () => {
    const state = setup();
    state.memories.push({
      id: crypto.randomUUID(), kind: "long", body: "午後の一時間は空けたい", expires_at: null, created_at: now,
      context_kind: "time", context: { startMinute: 900, endMinute: 960, weekdays: null, stance: "avoid", load: "any" },
    });
    const tomorrow = addDays(today, 1);
    const response = await request("POST", "/v1/calls", {
      now, kind: "morning", events: [], future: { through: tomorrow, busy: [] },
    }, fakeScheduler());
    expect(response.status).toBe(201);
    const { slotContext } = await response.json<{ slotContext: CallSlotContext }>();
    expect(slotContext.days).toHaveLength(2);
    for (const [i, day] of slotContext.days.entries()) {
      const date = addDays(today, i);
      const start = at(date, "15:00");
      const end = at(date, "16:00");
      expect(day.free.some(w => w.start < end && start < w.end)).toBe(false);
      expect(day.free.some(w => w.end === start)).toBe(true);
      expect(day.free.some(w => w.start === end && w.end >= at(date, "16:25"))).toBe(true);
    }
  });

  it("本人の時間帯が履歴より優先され、計画・通話・記録の時刻が一致する", async () => {
    const state = setup();
    const long = { id: crypto.randomUUID(), kind: "long", body: "午前に進めやすい", expires_at: null, created_at: now };
    state.memories.push({ ...long, context_kind: "time", context: {
      startMinute: 600, endMinute: 660, weekdays: [2], stance: "suits", load: "heavy",
    } });
    const plan = await state.getPlan();
    const [query] = state.queries("fm_memories");
    expect(query?.get("select")).toBe("context_kind,context,created_at");
    expect(query?.get("kind")).toBe("eq.long");
    expect(query?.get("context_kind")).toBe("in.(time,place)");
    expect(query?.get("order")).toBe("created_at.desc,id.asc");
    expect(plan.blocks[0]?.start).toBe(Date.parse(at(today, "10:00")));
    expect(JSON.stringify(plan)).not.toMatch(/午前に進めやすい|startMinute|context_kind/u);
    const response = await request("POST", "/v1/calls", { now, kind: "morning", events: [] }, fakeScheduler());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ variables: {
      proposed_plan: "今日は1個の案。次は10:00 原稿「構成」",
      condition_note: "今日の余裕の目安はいつもどおり。本人が進めやすいと話していた時間帯に重い作業を寄せる案にしてある。",
    } });
    expect(state.records).toHaveLength(2);
    expect(state.records[0]).toEqual(state.records[1]);
    expect(state.records[0]).toMatchObject({ p_placements: [{ placed_at: "2026-12-07T01:00:00.000Z" }] });
  });

  it("場所が届かない日は場所の記憶を効かせず、記憶を読めない日にも履歴どおりの計画を返す", async () => {
    const state = setup();
    const plain = await state.getPlan();
    state.memories.push({ context_kind: "place", created_at: now, context: { place: "home", stance: "avoid", load: "heavy" } });
    expect(await state.getPlan()).toEqual(plain);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.failure.add("fm_memories");
    expect(await state.getPlan()).toEqual(plain);
    expect(log.mock.calls).toEqual([["PostgREST", "fm_memories", 503]]);
  });

  it("通話開始で配置用の記憶だけが読めなくても、履歴どおりの案を返す", async () => {
    const state = setup();
    state.failure.add("time");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await request("POST", "/v1/calls", { now, kind: "morning", events: [] }, fakeScheduler());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ variables: {
      proposed_plan: "今日は1個の案。次は14:00 原稿「構成」", condition_note: "今日の余裕の目安はいつもどおり。",
    } });
    expect(log.mock.calls).toEqual([["PostgREST", "fm_memories", 503]]);
  });

  it("時間帯の2ページ目を読み取れなければ、1ページ目だけで配置しない", async () => {
    const state = setup();
    const preference = { context_kind: "time", created_at: now, context: {
      startMinute: 600, endMinute: 660, weekdays: null, stance: "suits", load: "heavy",
    } };
    state.memories.push(...Array.from({ length: 500 }, () => preference), { ...preference, context: null });
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(at(today, "14:00")));
    expect(state.queries("fm_memories").map(q => q.get("offset"))).toEqual(["0", "500"]);
  });

  it("本人の初回配置を14時の前後で分け、前日の未達を含めて、初回の案から後半に寄せる", async () => {
    const state = setup();
    const plan = await state.getPlan();
    const [placed] = state.queries("fm_placements");
    expect(placed?.get("select")).toBe("plan_date,load,first_placed_at,placed_at,outcome,done_at,place_kind,place_name");
    expect(placed?.getAll("plan_date")).toEqual(["gte.2026-11-09", "lt.2026-12-07"]);
    expect(placed?.get("outcome")).toBe("in.(done,missed)");
    const [focus] = state.queries("fm_focus_sessions");
    expect(focus?.get("select")).toBe("started_at");
    expect(focus?.getAll("started_at")).toEqual(["gte.2026-11-08T19:00:00.000Z", "lt.2026-12-06T19:00:00.000Z"]);
    expect(focus?.get("ended_at")).toBe("not.is.null");
    const past = state.queries("fm_condition_daily").find((q) => q.get("select") === "day,level");
    expect(past?.getAll("day")).toEqual(placed?.getAll("plan_date"));
    expect(plan.blocks[0]).toMatchObject({ taskId, stepId, start: Date.parse(at(today, "14:00")) });
    expect(plan.pacing.maxFocusBlocks).toBe(4);
    expect(plan.reasonKey).toBeUndefined();
    expect(plan).not.toHaveProperty("habit");
    expect(state.writes).toEqual(["fm_placements", "rpc/fm_record_placements"]);
    expect(state.records).toEqual([{ p_plan_date: today, p_now: now, p_placements: [
      { task_id: taskId, step_id: stepId, load: "heavy", placed_at: "2026-12-07T05:00:00.000Z" },
    ] }]);
  });

  it("朝の通話にも同じ時刻を提案し、開始時刻の合意は書き込まない", async () => {
    const state = setup();
    const response = await request("POST", "/v1/calls", { now, kind: "morning", events: [] }, fakeScheduler());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ variables: {
      proposed_plan: "今日は1個の案。次は14:00 原稿「構成」", condition_note: "今日の余裕の目安はいつもどおり。",
    } });
    expect(state.writes.sort()).toEqual(["fm_calls", "fm_placements", "rpc/fm_record_placements"]);
  });

  it("6日分しかなく前後各8件にも届かなければ、履歴なしと同じ案を返す", async () => {
    const empty = await setup(0).getPlan();
    expect(await setup(6).getPlan()).toEqual(empty);
  });

  it("段階が低い日を向きの集計から外し、上限の集計には残す", async () => {
    const state = setup();
    state.levels.splice(0, 1, { day: "2026-12-06", level: "low" });
    const plan = await state.getPlan();
    expect(plan.blocks[0]?.start).toBe(Date.parse(now));
    expect(plan.pacing.maxFocusBlocks).toBe(4);
  });

  it("集中が19件なら境目は正午のままなので、13時と15時の差で動かさない", async () => {
    const state = setup();
    state.sessions.splice(19);
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(now));
  });

  it("置いた空きの場所ごとのやれた割合を読み、場所の分かる今日の空きに返す", async () => {
    const state = setup();
    for (const row of state.placements) {
      Object.assign(row, row.done_at ? { place_kind: "other", place_name: "図書館" } : { place_kind: "home" });
    }
    const places = [
      { start: now, end: at(today, "13:00"), kind: "home" },
      { start: at(today, "13:00"), end: at(today, "18:00"), kind: "other", name: "図書館" },
    ];
    const response = await request("POST", "/v1/plan/today", { now, events: [], places });
    expect(response.status).toBe(200);
    const plan = await response.json<DayPlan>();
    const [first] = plan.blocks.filter(block => block.kind === "focus");
    expect(first?.where).toEqual({ kind: "other", name: "図書館", reason: "record_suits" });
    expect(Date.parse(at(today, "13:00")) <= (first?.start ?? 0)).toBe(true);
    expect(state.records.at(-1)).toMatchObject({ p_placements: [{ place_kind: "other", place_name: "図書館" }] });
  });

  it("1ページに収まらない配置も読み切る", async () => {
    const state = setup();
    const day = "2026-12-06";
    state.placements.unshift(...Array.from({ length: 500 }, () => ({
      plan_date: day, first_placed_at: at(day, "08:00"), placed_at: at(day, "08:00"), load: "normal", outcome: "missed", done_at: null,
      place_kind: null, place_name: null,
    })));
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(at(today, "14:00")));
    expect(state.queries("fm_placements").map((q) => q.get("offset"))).toEqual(["0", "500"]);
  });

  it("履歴の一部を読めなければ偏った補正をせず、通常の案を返す", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const empty = await setup(0).getPlan();
    const state = setup();
    state.failure.add("fm_focus_sessions");
    expect(await state.getPlan()).toEqual(empty);
    expect(log.mock.calls).toEqual([["PostgREST", "fm_focus_sessions", 503]]);
  });

  it("初回時刻が不正なら置き直し時刻で代用せず、履歴の内容もログに残さない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const empty = await setup(0).getPlan();
    const state = setup();
    for (const row of state.placements) row.first_placed_at = "invalid";
    expect(await state.getPlan()).toEqual(empty);
    expect(log.mock.calls).toEqual([["PostgREST", "placement_history", 0]]);
  });
});
