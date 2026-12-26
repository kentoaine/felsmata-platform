import { describe, expect, it } from "vitest";
import { buildDayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import { Db } from "../../src/db";
import type { TaskWithSteps } from "../../src/models";
import { todaysPlan } from "../../src/planning/today";

const now = "2026-12-07T09:00:00+09:00";
const timeZone = "Asia/Tokyo";
const profile = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 420, morning_call_minutes: null, evening_call_minutes: null,
  metric_sources: {}, onboarded_at: null,
};

function task(load: TaskWithSteps["load"], dueAt: string | null = null): TaskWithSteps {
  return {
    id: load, title: load, load, due_at: dueAt, status: "open", source: "manual", category_id: null,
    goal: "", created_at: now, completed_at: null, decompose_failed: false, fm_task_phases: [], fm_task_steps: [],
  };
}

const day: DayPlanInput = {
  now, profile, timeZone, events: [], sleep: [], tasks: [task("normal"), task("heavy"), task("light")],
};

const at = (time: string) => `2026-12-07T${time}:00+09:00`;

it.each(["low", "steady", "good"] as const)("総合の段階が%sでも、同じ帯のときは同じ配置になる", async level => {
  const work = [task("heavy", at("16:00")), task("normal", at("18:00")), task("light")];
  const input = { ...day, tasks: work, rest: "usual" as const };
  const plan = await buildDayPlan({ ...input, level, score: 60 });
  expect(plan.level).toBe(level);
  expect(plan.decision).toEqual((await buildDayPlan(input)).decision);
  expect(plan.decision.limitMinutes).toBe(300);
});

it("本人が決めた時刻を動かさず、生活の時間帯と衝突したら別の時刻に移さない", async () => {
  const blocked = { start: at("13:45"), end: at("15:10"), title: "", noTaskOnly: true };
  const fixed = { ...task("heavy"), id: "agreed", planned_at: at("10:00") };
  const input = { ...day, rest: "usual" as const, tasks: [fixed], events: [blocked] };
  const plan = await buildDayPlan(input);
  expect(plan.decision.blocks[0]).toMatchObject({ taskId: fixed.id, start: Date.parse(fixed.planned_at), agreed: true });
  const inside = { ...fixed, planned_at: at("14:00") };
  const conflict = await buildDayPlan({ ...input, tasks: [inside] });
  expect(conflict.decision.conflicts).toEqual([{ actionId: fixed.id, start: Date.parse(inside.planned_at) }]);
  expect(conflict.blocks).toEqual([]);
});

it("同じ計画日なら翌暦日の合意時刻を前半に引き寄せない", async () => {
  const agreed = { ...task("normal"), planned_at: "2026-12-08T00:15:00+09:00" };
  const late = { ...profile, wake_minutes: 720, bedtime_minutes: 1680 };
  const plan = await buildDayPlan({ ...day, rest: "usual", profile: late, now: at("12:45"), tasks: [agreed] });
  expect(plan.decision.blocks[0]).toMatchObject({ taskId: agreed.id, start: Date.parse(agreed.planned_at), agreed: true });
});

it("完了した分と合意を一度だけ引き、余裕のない日の合意と衝突を区別する", async () => {
  const tasks = ["09:00", "10:00"].map(t => ({ ...task("normal"), id: t, planned_at: at(t) }));
  const plan = await buildDayPlan({ ...day, tasks, rest: "usual", doneMinutesToday: 275 });
  expect(plan.decision.usedMinutes).toBe(300);
  expect(plan.decision.blocks.map(b => b.actionId)).toEqual(["09:00"]);
  expect(plan.decision.conflicts.map(b => b.actionId)).toEqual(["10:00"]);
});

describe("todaysPlan の段階と点数の読み取り", () => {
  const today = "2026-12-07";
  const yesterday = { day: "2026-12-06", level: "low", score: 30 };
  const steadyToday = { day: today, level: "steady", score: 60 };
  const goodYesterday = { day: yesterday.day, level: "good", score: 80 };
  const tasks = [
    { ...task("normal"), id: "11111111-1111-4111-8111-111111111111" },
    { ...task("heavy"), id: "22222222-2222-4222-8222-222222222222" },
  ];

  it.each([
    { rows: [], level: "steady", hasConditionToday: false },
    { rows: [yesterday], level: "steady", hasConditionToday: false },
    { rows: [{ day: today, level: "low" }], level: "steady", hasConditionToday: false },
    { rows: [{ day: today, score: 30 }], level: "steady", hasConditionToday: false },
    { rows: [{ day: today, sleep_band: "low" }], level: "steady", hasConditionToday: false },
    { rows: [steadyToday], level: "steady", hasConditionToday: true },
    { rows: [{ day: today, level: "low", score: 0 }], level: "low", hasConditionToday: true },
    { at: "2026-12-06T15:30:00Z", planDate: yesterday.day, rows: [goodYesterday], level: "good", hasConditionToday: true },
    { at: "2026-12-06T15:30:00Z", planDate: yesterday.day, rows: [{ ...goodYesterday, day: today }], level: "steady", hasConditionToday: false },
    { at: "2026-12-07T03:59:00+09:00", planDate: yesterday.day, rows: [yesterday], level: "low", hasConditionToday: true },
    { at: "2026-12-07T04:00:00+09:00", planDate: today, rows: [steadyToday], level: "steady", hasConditionToday: true },
    { rows: [{ ...steadyToday, sleep_band: "low", recovery_band: null, schedule_band: "mid" }], level: "steady", hasConditionToday: true, axes: { sleep: "low", recovery: null, schedule: "mid" } },
  ])("$rows を計画日で照合して $level で計画する", async ({ rows, at = now, planDate = today, level, hasConditionToday, axes }) => {
    const db = new Db("https://example.invalid", "", "", (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/fm_profiles")) return Promise.resolve(Response.json([profile]));
      if (pathname.endsWith("/fm_tasks")) return Promise.resolve(Response.json(tasks));
      if (pathname.endsWith("/fm_action_history") || pathname.endsWith("/fm_action_actuals") || pathname.endsWith("/fm_memories")) {
        return Promise.resolve(Response.json([]));
      }
      expect(pathname).toMatch(/\/fm_condition_daily$/);
      expect(searchParams.get("select")).toBe("day,level,score,sleep_band,recovery_band,schedule_band");
      expect(searchParams.get("day")).toBe(`eq.${planDate}`);
      return Promise.resolve(Response.json(rows));
    });
    const { plan } = await todaysPlan(db, { TIME_ZONE: timeZone }, profile.user_id, { now: at, events: [], sleep: [] });
    expect(plan.date).toBe(planDate);
    expect(plan.level).toBe(level);
    expect(plan.hasConditionToday).toBe(hasConditionToday);
    expect(plan.reasonKey).toBeUndefined();
    expect(plan.axes).toEqual(axes);
    expect(plan.decision.restKnown).toBe(rows.some(row => row.day === planDate && "sleep_band" in row));
    expect(plan).not.toHaveProperty("score");
    expect(plan).not.toHaveProperty("currentWindow");
    expect(plan).not.toHaveProperty("taskQuestions");
    expect(plan).not.toHaveProperty("tomorrowStart");
  });
});
