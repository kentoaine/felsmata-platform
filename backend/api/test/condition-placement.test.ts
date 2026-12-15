import { capacityFor } from "@felsmata/rhythm";
import { describe, expect, it } from "vitest";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { Db } from "../src/db";
import type { TaskWithSteps } from "../src/models";
import { placeBlocks, type PendingStep } from "../src/pomodoro";
import { todaysPlan } from "../src/routes/plan";

const MINUTE = 60_000;
const now = "2026-12-07T09:00:00+09:00";
const start = Date.parse(now);
const noon = Date.parse("2026-12-07T12:00:00+09:00");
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

function step(id: number, load: PendingStep["load"] = "heavy"): PendingStep {
  return {
    taskId: String(id), stepId: String(id), taskTitle: String(id), stepTitle: "", minutes: 25,
    load, dueAt: null, todayBudgetMinutes: 25,
  };
}

describe("当日計画に反映する配置", () => {
  it.each([
    { level: "low", score: 30, order: ["light", "normal", "heavy"], reason: "low_heavy_later" },
    { level: "steady", score: 60, order: ["normal", "heavy", "light"], reason: undefined },
    { level: "good", score: 90, order: ["heavy", "normal", "light"], reason: "good_heavy_morning" },
    { level: null, score: 90, order: ["normal", "heavy", "light"], reason: undefined },
    { level: "low", score: null, order: ["normal", "heavy", "light"], reason: undefined },
  ] as const)("$level / $score の順序・時刻・理由を揃える", async ({ level, score, order, reason }) => {
    const input = { ...day, level, score };
    const plan = await buildDayPlan(input);
    const focus = plan.blocks.filter((block) => block.kind === "focus");
    expect(focus.map((block) => block.taskId)).toEqual(order);
    expect(plan.reasonKey).toBe(reason);
    expect(plan.level).toBe(score === null ? "steady" : level ?? "steady");
    const heavy = focus.find((block) => block.taskId === "heavy");
    if (reason === "low_heavy_later") expect(heavy?.start).toBeGreaterThanOrEqual(noon);
    if (reason === "good_heavy_morning") expect(heavy?.start).toBeLessThan(noon);
    expect(await buildDayPlan(input)).toEqual(plan);
  });

  it.each(["low", "good"] as const)("%s でも締切48時間ちょうどの重い作業を先に置く", async (level) => {
    const tasks = [task("normal"), task("heavy", "2026-12-09T09:00:00+09:00")];
    const plan = await buildDayPlan({ ...day, level, score: 50, tasks });
    expect(plan.blocks[0]?.taskId).toBe("heavy");
    expect(plan.blocks[0]?.start).toBeLessThan(noon);
    expect(plan.reasonKey).toBeUndefined();
  });

  it.each([
    { level: "low", maximum: 150 }, { level: "steady", maximum: 250 }, { level: "good", maximum: 300 },
  ] as const)("$level は集中時間を $maximum 分までに収める", ({ level, maximum }) => {
    const { blocks } = placeBlocks({
      now: start, noon, capacity: capacityFor(level, 50), windows: [{ start, end: start + 600 * MINUTE }],
      steps: Array.from({ length: 20 }, (_, i) => step(i)),
    });
    const focus = blocks.filter((block) => block.kind === "focus");
    expect(focus.reduce((sum, block) => sum + (block.end - block.start) / MINUTE, 0)).toBe(maximum);
  });

  it("午後の空きが少ない日は、今日入る重い作業を午前の後半にも残す", () => {
    const middayEnd = noon + 35 * MINUTE;
    const morningEnd = start + 120 * MINUTE;
    const { blocks, reasonKey } = placeBlocks({
      now: start, noon, capacity: capacityFor("low", 30), steps: [step(1), step(2), step(3)],
      windows: [{ start, end: morningEnd }, { start: noon, end: middayEnd }],
    });
    const focus = blocks.filter((block) => block.kind === "focus");
    expect(focus.map((block) => block.taskId)).toEqual(["1", "2", "3"]);
    expect(focus[0]?.start).toBe(morningEnd - 80 * MINUTE);
    expect(focus[1]?.end).toBe(morningEnd - 20 * MINUTE);
    expect(focus[2]?.start).toBe(noon);
    expect(reasonKey).toBe("low_heavy_later");
    expect(blocks.filter((block) => block.kind === "break").map((block) => (block.end - block.start) / MINUTE))
      .toEqual([10, 20, 10]);
    expect(blocks.every((block, i) => i === 0 || block.start >= (blocks[i - 1]?.end ?? 0))).toBe(true);
  });

  it("午前の空き枠しかない日は、休憩を残せる最後の時刻に重い作業を置く", () => {
    const morningEnd = start + 120 * MINUTE;
    const { blocks, reasonKey } = placeBlocks({
      now: start, noon, capacity: capacityFor("low", 30), steps: [step(1)], windows: [{ start, end: morningEnd }],
    });
    expect(blocks.map((block) => [block.kind, block.start, block.end])).toEqual([
      ["focus", morningEnd - 35 * MINUTE, morningEnd - 10 * MINUTE],
      ["break", morningEnd - 10 * MINUTE, morningEnd],
    ]);
    expect(reasonKey).toBe("low_heavy_later");
  });

  it.each(["good", "low"] as const)("午後しか空かず重い作業だけなら %s の理由を付けない", (level) => {
    const { blocks, reasonKey } = placeBlocks({
      now: noon, noon, capacity: capacityFor(level, 50), steps: [step(1)],
      windows: [{ start: noon, end: noon + 25 * MINUTE }],
    });
    expect(blocks[0]?.start).toBe(noon);
    expect(reasonKey).toBeUndefined();
  });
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
    { rows: [steadyToday], level: "steady", hasConditionToday: true },
    { rows: [{ day: today, level: "low", score: 0 }], level: "low", hasConditionToday: true, reason: "low_heavy_later" },
    { at: "2026-12-06T15:30:00Z", planDate: yesterday.day, rows: [goodYesterday], level: "good", hasConditionToday: true },
    { at: "2026-12-06T15:30:00Z", planDate: yesterday.day, rows: [{ ...goodYesterday, day: today }], level: "steady", hasConditionToday: false },
    { at: "2026-12-07T03:59:00+09:00", planDate: yesterday.day, rows: [yesterday], level: "low", hasConditionToday: true },
    { at: "2026-12-07T04:00:00+09:00", planDate: today, rows: [steadyToday], level: "steady", hasConditionToday: true },
    { rows: [{ ...steadyToday, sleep_band: "low", recovery_band: null, schedule_band: "mid" }], level: "steady", hasConditionToday: true, reason: "sleep_heavy_later", axes: { sleep: "low", recovery: null, schedule: "mid" } },
  ])("$rows を計画日で照合して $level で計画する", async ({ rows, at = now, planDate = today, level, hasConditionToday, reason, axes }) => {
    const db = new Db("https://example.invalid", "", "", (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/fm_profiles")) return Promise.resolve(Response.json([profile]));
      if (pathname.endsWith("/fm_tasks")) return Promise.resolve(Response.json(tasks));
      expect(pathname).toMatch(/\/fm_condition_daily$/);
      expect(searchParams.get("select")).toBe("day,level,score,sleep_band,recovery_band,schedule_band");
      expect(searchParams.get("day")).toBe(`eq.${planDate}`);
      return Promise.resolve(Response.json(rows));
    });
    const { plan } = await todaysPlan(db, { TIME_ZONE: timeZone }, profile.user_id, { now: at, events: [], sleep: [] });
    expect(plan.date).toBe(planDate);
    expect(plan.level).toBe(level);
    expect(plan.hasConditionToday).toBe(hasConditionToday);
    expect(plan.reasonKey).toBe(reason);
    expect(plan.axes).toEqual(axes);
    expect(plan).not.toHaveProperty("score");
    expect(plan).not.toHaveProperty("currentWindow");
    expect(plan).not.toHaveProperty("taskQuestions");
    expect(plan).not.toHaveProperty("tomorrowStart");
  });
});
