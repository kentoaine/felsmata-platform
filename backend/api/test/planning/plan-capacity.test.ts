import { verifyDecision, type CapacitySignals } from "@felsmata/rhythm";
import { afterEach, expect, it, vi } from "vitest";
import { buildDayPlan, type DayPlan } from "../../src/planning/day-plan";
import { prepareDay, projectDays } from "../../src/planning/day-projection";
import { dayInput } from "../../src/planning/day-input";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeNode } from "../tasks/fake-task-tree";
import { fakeDb, request, userId } from "../groups/group-request";
import { oldDayPlan } from "../old-build-models";
import { instant, studentDay } from "./student-day";
import { taskRow } from "../tasks/task-tree-api";

const now = instant("09:00");
const usual = {
  version: 1, sleep: { nights: 28, lastNight: 60, debt: 60, regularity: 60 },
  recovery: { days: 30, hrv: 60, restingHeartRate: 60 },
} satisfies CapacitySignals;
const profile = { ...studentDay("09:00", "usual").profile, user_id: userId };
const condition = { day: "2026-12-07", level: "low", score: 25, sleep_band: "low", recovery_band: "low" };
const base = { now, events: [] };
const privateFields = /"(?:lastNight|debt|regularity|hrv|restingHeartRate|subjective|carry|uncertainty|cognitive|physical|self_tired|self_good)"/u;

function setup() {
  const task = taskRow({ due_at: instant("20:00"), load: "heavy" });
  fakeNode(task, "本文", { minutes: 120, minutes_source: "stated", demand_cognitive: 3, demand_physical: 1 });
  const history: object[] = [];
  const archived: object[] = [];
  const reads: string[] = [];
  const writes: { resource: string; body: unknown }[] = [];
  fakeDb().mockImplementation((url, init) => {
    if (url.origin === "https://api.elevenlabs.io") return Response.json({ token: "" });
    const resource = url.pathname.replace("/rest/v1/", "");
    if (init.method === "GET") {
      reads.push(resource);
      if (resource === "fm_profiles") return Response.json([profile]);
      if (resource === "fm_tasks") return Response.json([task]);
      if (resource === "fm_task_nodes") return Response.json(archived);
      if (resource === "fm_action_history") return Response.json(history);
      if (resource === "fm_condition_daily") return Response.json([condition]);
      return Response.json([]);
    }
    if (resource === "rpc/fm_action_actuals") return Response.json([]);
    writes.push({ resource, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
    if (resource === "rpc/fm_record_day_decision") return new Response(null, { status: 204 });
    if (resource === "fm_calls") return Response.json([{
      id: crypto.randomUUID(), kind: "morning", conversation_id: null, started_at: now, ended_at: null, summary: "",
    }]);
    throw new Error("unexpected_write");
  });
  const plan = async (extra: object) => {
    const response = await request("POST", "/v1/plan/today", { ...base, ...extra });
    expect(response.status).toBe(200);
    return response.json<DayPlan>();
  };
  return { plan, task, history, archived, reads, writes };
}

afterEach(() => vi.unstubAllGlobals());

it("点数と申告の有無を毎回計算し、計画の最上位だけに要約を返し、保存しない", async () => {
  const { plan, reads, writes } = setup();
  const capacity = {
    ...usual, sleep: { nights: 7, lastNight: 10, debt: 20 },
    recovery: { days: 30, hrv: 23, restingHeartRate: 26 }, subjective: { level: "tired", at: now }, ease: true,
  };
  const first = await plan({ capacity });
  expect(first.capacity).toEqual({
    level: "low", basis: ["sleep_short", "sleep_debt", "recovery_low", "self_tired", "ease"], missing: [], uncertain: false,
  });
  expect(first.hasConditionToday).toBe(false);
  expect(first).not.toHaveProperty("axes");
  expect(first.decision).not.toHaveProperty("capacity");
  expect(JSON.stringify(first.decision)).not.toMatch(privateFields);
  expect(first.sleepDebtMinutes).toBe(0);
  expect(first.pacing.eased).toBe(true);
  const second = await plan({ capacity: { version: 1 } });
  expect(second.capacity).toEqual({
    level: "steady", basis: [], missing: ["sleep", "recovery", "subjective"], uncertain: true,
  });
  expect(second.decision.limitMinutes).toBeGreaterThan(first.decision.limitMinutes);
  expect(reads).not.toContain("fm_condition_daily");
  expect(writes.map(w => w.resource)).toEqual(["rpc/fm_record_day_decision", "rpc/fm_record_day_decision"]);
  expect(JSON.stringify(writes)).not.toMatch(privateFields);
  expect(JSON.stringify(writes)).not.toContain('"capacity"');
});

it("通話にも同じ上限を使い、通話の変数・記録・decision に点数も倍率も渡さない", async () => {
  const { plan, writes, reads } = setup();
  const capacity = { ...usual, subjective: { level: "exhausted", at: now } };
  const expected = await plan({ capacity });
  const response = await request("POST", "/v1/calls", { ...base, capacity, kind: "morning" }, fakeScheduler());
  expect(response.status).toBe(201);
  const call = await response.json<{ decision: DayPlan["decision"] }>();
  expect(call.decision.limitMinutes).toBe(expected.decision.limitMinutes);
  expect(call.decision).not.toHaveProperty("capacity");
  expect(JSON.stringify({ call, writes })).not.toMatch(privateFields);
  expect(reads).not.toContain("fm_condition_daily");
  expect(writes.map(w => w.resource)).not.toContain("fm_condition_daily");
});

it("ふだんの点数でも点数なしでも、旧 usual の予定と作業に不足・警告・質問を足さない", async () => {
  const { plan } = setup();
  const events = [{ start: instant("13:00"), end: instant("13:30"), title: "予定" }];
  for (const values of [{ rest: "usual" }, { capacity: usual }, { capacity: { version: 1 } }]) {
    const day = await plan({ events, omitCondition: true, ...values });
    expect(day.decision.outlooks[0]).toMatchObject({ outlook: "ok", shortageMinutes: 0, remedies: [], todayMinutes: 120 });
    expect(day.decision).not.toHaveProperty("question");
  }
});

it("旧入力には従来の段階と帯を返し、要約も倍率も足さない", async () => {
  const { plan, reads } = setup();
  const old = await plan({ easeToday: true });
  expect(reads).toContain("fm_condition_daily");
  expect(oldDayPlan.parse(old)).toMatchObject({ level: "low", hasConditionToday: true, pacing: { eased: true } });
  expect(old.axes).toMatchObject({ sleep: "low", recovery: "low" });
  expect(old.decision.limitMinutes).toBe(168);
  expect(old).not.toHaveProperty("capacity");
  expect(old.decision).not.toHaveProperty("capacity");
  const explicit = await plan({ rest: "usual", easeToday: true, easeForNow: true, omitCondition: true });
  expect(explicit.decision.limitMinutes).toBe(270);
  expect(explicit.pacing.eased).toBe(false);
  expect(reads.filter(table => table === "fm_condition_daily")).toHaveLength(1);
});

it("同時に届いた旧入力と回復の帯を重ねず、本人が軽くと選んだときだけ ease を使う", async () => {
  const { plan } = setup();
  const old = { rest: "very_short", easeForNow: true, easeToday: true, omitCondition: false };
  const normal = await plan({ ...old, capacity: usual });
  const eased = await plan({ ...old, capacity: { ...usual, ease: true } });
  expect(normal.capacity).toEqual({ level: "steady", basis: [], missing: ["subjective"], uncertain: false });
  expect(normal.decision.limitMinutes).toBe(300);
  expect(normal.pacing.eased).toBe(false);
  expect(eased.capacity?.basis).toEqual(["ease"]);
  expect(eased.decision.limitMinutes).toBe(240);
  expect(eased.pacing.eased).toBe(true);
});

it.each(["03:59", "09:01"])("申告が計画日前か未来なら無効にする（%s）", async clock => {
  const { plan } = setup();
  const day = await plan({ capacity: { ...usual, subjective: { level: "tired", at: instant(clock) } } });
  expect(day.capacity?.missing).toEqual(["subjective"]);
  expect(day.decision.limitMinutes).toBe(300);
});

it("申告は計画日が切り替わる4時ちょうどから使う", async () => {
  const { plan } = setup();
  const day = await plan({ capacity: { ...usual, subjective: { level: "good", at: instant("04:00") } } });
  expect(day.capacity).toEqual({ level: "good", basis: ["self_good"], missing: [], uncertain: false });
});

it.each(["/v1/plan/today", "/v1/calls"])("不明な入力値を応答に含めず DB にも送らない（%s）", async path => {
  const { reads, writes } = setup();
  const invalid = { ...usual, sleep: { nights: 7, raw: "invalid-sample-23941" } };
  const response = await request("POST", path, { ...base, kind: "morning", capacity: invalid }, fakeScheduler());
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("invalid-sample-23941");
  expect(reads).toEqual([]);
  expect(writes).toEqual([]);
});

it("点数・日数と申告時刻を検証し、余分な健康の項目は全階層で拒む", () => {
  for (const capacity of [
    { version: 2 }, { ...usual, raw: 1 }, { ...usual, sleep: { nights: 3, raw: 1 } },
    { ...usual, sleep: { nights: 29 } }, { ...usual, sleep: { lastNight: -1, nights: 0 } },
    { ...usual, recovery: { days: 61 } }, { ...usual, recovery: { days: 30, hrv: 101 } },
    { ...usual, recovery: { days: 30, restingHeartRate: 39.5 } }, { ...usual, recovery: { days: 30, raw: 1 } },
    { ...usual, subjective: { level: "usual", at: now, raw: 1 } },
    { ...usual, subjective: { level: "good", at: "2026-12-07T08:00:00" } },
  ]) expect(dayInput.safeParse({ ...base, capacity }).success).toBe(false);
  expect(dayInput.parse({ ...base, capacity: usual }).capacity).toEqual(usual);
});

it("今日と先の全配置を同じ検査器で照合し、昨夜の不足と以前の負債だけを持ち越す", async () => {
  const capacity = {
    ...usual, sleep: { lastNight: 20, nights: 7, debt: 20 }, ease: true,
    recovery: { days: 30, hrv: 25, restingHeartRate: 20 },
  };
  const input = { ...studentDay("09:00", "usual"), capacity };
  const prepared = prepareDay(input);
  const projection = projectDays(input, prepared);
  expect(projection.futureDecisions.length).toBeGreaterThan(1);
  expect(verifyDecision(prepared.engine, projection)).toEqual([]);
  expect(prepared.future[0]?.capacity.cognitive).toBeCloseTo(1 - 0.12 - 0.03 * 6 * 0.75);
  expect(prepared.future[2]?.capacity.cognitive).toBeCloseTo(1 - 0.03 * (6 + 2) * 0.25);
  expect(prepared.future[3]?.capacity.cognitive).toBe(1);
  const response = await buildDayPlan(input);
  expect(response).not.toHaveProperty("futureDecisions");
  expect(response.decision).not.toHaveProperty("capacity");
});

it.each([[true, 1], [false, 1], [true, null], [false, null]] as const)(
  "体の重い作業を終えても頭の上限は残す（作業中のタスク %s、頭の負荷 %s）", async (open, cognitive) => {
    const { task, plan, history, reads, archived } = setup();
    const previous = open ? task : taskRow({ status: "done" });
    const done = fakeNode(previous, "運搬", { done_at: instant("08:45"), demand_cognitive: cognitive, demand_physical: 3 });
    if (!open) archived.push(done);
    history.push({
      task_id: previous.id, action_id: done.id, at: instant("06:45"), load: "heavy", kind: "completed",
      reason: null, place_kind: null, active_seconds: 120 * 60,
    });
    const result = await plan({ capacity: usual });
    expect(result.decision.usedMinutes).toBe(240);
    expect(result.decision.outlooks[0]).toMatchObject({ todayMinutes: 120, shortageMinutes: 0 });
    expect(reads.includes("fm_task_nodes")).toBe(!open);
  },
);

it("完了タスクの照会に失敗しても既知の負荷を保ち、未確認の実績だけ両上限から引く", async () => {
  const { task, plan, history, archived } = setup();
  const known = fakeNode(task, "運搬", { done_at: instant("07:30"), demand_cognitive: 1, demand_physical: 3 });
  const work = { load: "heavy", kind: "completed", reason: null, place_kind: null };
  history.push(
    { ...work, task_id: task.id, action_id: known.id, at: instant("06:30"), active_seconds: 60 * 60 },
    { ...work, task_id: crypto.randomUUID(), action_id: crypto.randomUUID(), at: instant("07:30"), active_seconds: 80 * 60 },
  );
  archived.push({ id: "invalid" });
  const result = await plan({ capacity: usual });
  expect(result.decision.usedMinutes).toBe(240);
  expect(result.decision.outlooks[0]).toMatchObject({ todayMinutes: 100 });
});
