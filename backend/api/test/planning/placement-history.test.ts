import { addDays } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallSlotContext } from "../../src/calls/call-slots";
import type { DayPlan } from "../../src/planning/day-plan";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeDb, request, userId } from "../groups/group-request";
import { consented } from "../tasks/task-tree-api";

const today = "2026-12-07";
const at = (day: string, time: string) => `${day}T${time}:00+09:00`;
const now = at(today, "09:00");
const taskId = crypto.randomUUID();
const stepId = crypto.randomUUID();
const task = {
  id: taskId, title: "原稿", goal: "", load: "heavy", status: "open", source: "manual", category_id: null,
  due_at: at(today, "18:00"), created_at: now, completed_at: null, decompose_failed: false,
  fm_task_steps: [{ id: stepId, task_id: taskId, title: "構成", minutes: 25, position: 0, done_at: null }],
};
const profile = {
  user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
  morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
};

function setup(count = 8, tasks: readonly object[] = [task], dayProfile = profile) {
  const memories: object[] = [];
  const history: object[] = Array.from({ length: count }, (_, i) => ({
    task_id: taskId, action_id: stepId, at: at(addDays(today, -1 - i), "10:30"), load: "heavy",
    kind: "completed", reason: null, active_seconds: 1500, place_kind: null,
  }));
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
      if (resource === "fm_profiles") return Response.json([dayProfile]);
      if (resource === "fm_tasks") return Response.json(tasks);
      if (resource === "fm_memories" && query.has("context_kind")) return Response.json(memories.slice(offset, end));
      if (resource === "fm_action_history") return Response.json(history.slice(offset, end));
      if (resource === "fm_condition_daily") return Response.json([{ day: today, level: "steady", score: 60, sleep_band: "mid" }]);
      return Response.json([]);
    }
    if (resource === "rpc/fm_action_actuals") return Response.json([]);
    writes.push(resource);
    if (resource === "rpc/fm_use_memories") return new Response(null, { status: 204 });
    if (resource === "rpc/fm_record_day_decision" && typeof init.body === "string") {
      records.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (resource === "fm_calls") return Response.json([{
      id: crypto.randomUUID(), kind: "morning", conversation_id: null, started_at: now, ended_at: null, summary: "",
    }]);
    throw new Error("unexpected_write");
  });
  const queries = (table: string) => reads.filter((url) => url.pathname.endsWith(`/${table}`)).map((url) => url.searchParams);
  const getPlan = async (extra: object = {}) => {
    const response = await request("POST", "/v1/plan/today", { now, events: [], ...extra });
    expect(response.status).toBe(200);
    return response.json<DayPlan>();
  };
  return { history, queries, getPlan, writes, records, failure, memories };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("本人の反応と集中から学ぶ朝の案", () => {
  it.each([
    ["started", null, "started"], ["started", 60, "started"], ["completed", 120, "started"],
    ["started", 0, "today"], ["started", 59, "today"], ["not_now", null, "today"],
  ] as const)("反応 %s、集中 %s 秒から着手を見分け、残りの作業量は変えない", async (kind, active_seconds, state) => {
    const { history, getPlan } = setup(0);
    history.push({ task_id: taskId, action_id: stepId, at: at(today, "08:05"), kind, load: "heavy",
      reason: null, place_kind: null, active_seconds });
    const { decision } = await getPlan();
    expect(decision.startBy).toEqual([{ taskId, state, day: state === "today" ? today : null }]);
    expect(decision.outlooks[0]?.remainingMinutes).toBe(25);
  });

  it.each([21, 84])("期限なしを25分進めたら、次は%d日後の締切に向けた一歩を残す", async days => {
    const due = { ...task, due_at: at(addDays(today, days), "17:00"), load: "normal" };
    const id = crypto.randomUUID();
    const optional = { ...task, id, title: "控えの作業", due_at: null, load: "normal",
      fm_task_steps: [{ ...task.fm_task_steps[0], id: crypto.randomUUID(), task_id: id }] };
    const state = setup(0, [due, optional]);
    const extra = { future: { through: addDays(today, 42), busy: [] } };
    const done = { task_id: crypto.randomUUID(), action_id: crypto.randomUUID(), at: at(today, "08:05"),
      kind: "completed", load: "normal", reason: null, place_kind: null, undated: true };
    state.history.push({ ...done, active_seconds: 1500 });
    const plan = await state.getPlan(extra);
    expect(state.queries("fm_action_history")[0]?.get("select")).toContain("undated");
    expect(plan.decision.blocks.map(b => b.taskId)).toEqual([taskId]);
    expect(plan.decision.usedMinutes).toBe(50);
    state.history[0] = { ...done, active_seconds: null };
    const checked = await state.getPlan(extra);
    expect(checked.decision.blocks.map(b => b.taskId)).toEqual([taskId]);
    expect(checked.decision.usedMinutes).toBe(25);
  });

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
    state.history.length = 0;
    const long = { id: crypto.randomUUID(), kind: "long", body: "午前に進めやすい", expires_at: null, created_at: now };
    state.memories.push({ ...long, context_kind: "time", context: {
      startMinute: 600, endMinute: 660, weekdays: [2], stance: "suits", load: "heavy",
    } });
    const plan = await state.getPlan();
    const [query] = state.queries("fm_memories");
    expect(query?.get("select")?.split(",")).toEqual(expect.arrayContaining(["id", "context_kind", "context", "created_at", "source"]));
    expect(query?.get("select")).not.toContain("body");
    expect(query?.get("superseded_at")).toBe("is.null");
    expect(state.writes).toContain("rpc/fm_use_memories");
    expect(query?.get("kind")).toBe("eq.long");
    expect(query?.get("context_kind")).toBe("in.(time,place)");
    expect(query?.get("order")).toBe("confirmed_at.desc.nullslast,created_at.desc,id.asc");
    expect(plan.blocks[0]?.start).toBe(Date.parse(at(today, "10:00")));
    expect(JSON.stringify(plan)).not.toMatch(/午前に進めやすい|startMinute|context_kind/u);
    const response = await request("POST", "/v1/calls", { now, kind: "morning", events: [] }, fakeScheduler());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ variables: {
      proposed_plan: "次は10:00 原稿「構成」（25分）",
      condition_note: "今日の余裕の目安はいつもどおり。余裕の目安や理由も話さず、体調やその原因は断定しない。本人が進めやすいと話していた時間帯に重い作業を寄せる案にしてある。",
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
      proposed_plan: "次は10:00 原稿「構成」（25分）", condition_note: "今日の余裕の目安はいつもどおり。余裕の目安や理由も話さず、体調やその原因は断定しない。",
    } });
    expect(log.mock.calls).toEqual([["PostgREST", "fm_memories", 503]]);
  });

  it("時間帯の2ページ目を読み取れなければ、1ページ目だけで配置しない", async () => {
    const state = setup();
    const preference = { context_kind: "time", created_at: now, context: {
      startMinute: 600, endMinute: 660, weekdays: null, stance: "suits", load: "heavy",
    } };
    state.memories.push(...Array.from({ length: 500 }, () => preference), { ...preference, context: null });
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(at(today, "10:00")));
    expect(state.queries("fm_memories").map(q => q.get("offset"))).toEqual(["0", "500"]);
    expect(state.writes).not.toContain("rpc/fm_use_memories");
  });

  it("案を未達に変えず、最初の返事から少しずつ効かせ、明示した好みを優先する", async () => {
    const state = setup(1);
    expect((await state.getPlan()).nextAction?.start).toBe(Date.parse(now));
    const sample = state.history[0];
    if (!sample) throw new Error("記録が必要");
    state.history.push(...Array.from({ length: 4 }, () => sample));
    expect((await state.getPlan()).nextAction?.start).toBe(Date.parse(at(today, "10:00")));
    state.memories.push({ context_kind: "time", created_at: now, context: {
      startMinute: 600, endMinute: 720, weekdays: null, stance: "avoid", load: "heavy",
    } });
    expect((await state.getPlan()).nextAction?.start).toBe(Date.parse(now));
    expect(state.writes).not.toContain("fm_placements");
    expect(state.queries("fm_placements")).toHaveLength(3);
    for (const query of state.queries("fm_placements")) {
      expect(query.get("outcome")).toBe("in.(pending,missed)");
      expect(query.get("select")).not.toMatch(/place_kind|place_name|title|load/u);
    }
  });

  it.each([1, 50, 51, 90, 180])("今日終えた%i分は開始の反応と重ねず、正味の長さで案の消費分に足す", async minutes => {
    const state = setup(0);
    const action = { task_id: taskId, action_id: crypto.randomUUID(), at: at(today, "05:00"),
      load: "heavy", reason: null, place_kind: null };
    state.history.push({ ...action, kind: "started", active_seconds: null },
      { ...action, kind: "completed", active_seconds: minutes * 60 },
      { ...action, at: at(today, "03:30"), kind: "completed", active_seconds: 1200 });
    const { decision } = await state.getPlan();
    const placed = decision.blocks.reduce((sum, block) => sum + (block.end - block.start) / 60_000, 0);
    expect(decision.usedMinutes - placed).toBe(minutes);
  });

  it("朝からの集中の正味時間を使い、同じ行動に気が乗らないと3回答えたら分け直しを勧める", async () => {
    const state = setup(0);
    const sample = { task_id: taskId, action_id: stepId, at: at(today, "08:00"), load: "heavy",
      kind: "not_now", reason: "not_feeling", place_kind: null, active_seconds: null };
    state.history.push(sample, sample, { ...sample, kind: "completed", reason: null, active_seconds: 20 * 60 });
    const before = (await state.getPlan()).decision;
    expect(before.breakdownSuggestions ?? []).toEqual([]);
    state.history.push(sample);
    const plan = await state.getPlan();
    expect(plan.decision.breakdownSuggestions).toEqual([{ taskId, actionId: stepId }]);
    expect(plan.decision.usedMinutes).toBe(45);
    expect(JSON.stringify(plan)).not.toMatch(/not_feeling|active_seconds/u);
  });

  it("同意があるときは名前を記録せず、同じ種類の場所で実際に始めた反応で空きの優先順位を変える", async () => {
    const state = setup(0, [task], { ...profile, ...consented });
    state.history.push(...Array.from({ length: 5 }, () => ({
      task_id: taskId, action_id: stepId, at: at(today, "08:30"), load: "light",
      kind: "started", reason: null, place_kind: "work", active_seconds: null,
    })));
    const plan = await state.getPlan({ places: [
      { kind: "home", start: now, end: at(today, "10:00") },
      { kind: "work", name: "作業室", start: at(today, "10:00"), end: at(today, "12:00") },
    ] });
    expect(plan.blocks[0]).toMatchObject({ start: Date.parse(at(today, "10:00")), where: { kind: "work", reason: "record_suits" } });
    expect(JSON.stringify(state.records)).not.toMatch(/作業室|place_name/u);
    expect(state.queries("fm_action_history")[0]?.get("select")).not.toContain("place_name");
  });

  it("履歴を読み切り、途中のページが壊れた時は一部だけで補正しない", async () => {
    const state = setup(0);
    const sample = { task_id: taskId, action_id: stepId, at: at(addDays(today, -1), "10:00"), load: "heavy",
      kind: "completed", reason: null, place_kind: null, active_seconds: 600 };
    state.history.push(...Array.from({ length: 501 }, () => sample));
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(at(today, "10:00")));
    expect(state.queries("fm_action_history").map(q => q.get("offset"))).toEqual(["0", "500"]);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.history[500] = { ...sample, at: "invalid" };
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(now));
    expect(log.mock.calls).toEqual([["PostgREST", "placement_history", 0]]);
    state.failure.add("fm_action_history");
    expect((await state.getPlan()).blocks[0]?.start).toBe(Date.parse(now));
  });
});
