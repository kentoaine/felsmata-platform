import { describe, expect, it } from "vitest";
import { buildDayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import type { ProfileRow, TaskWithSteps } from "../../src/models";

const timeZone = "Asia/Tokyo";
const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 420, morning_call_minutes: null, evening_call_minutes: null,
  metric_sources: {}, onboarded_at: null,
};

function task(id: string, dueAt: string | null, minutes: readonly number[], load: TaskWithSteps["load"] = "normal"): TaskWithSteps {
  return {
    id, category_id: null, title: id, goal: "", due_at: dueAt, load, status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null, decompose_failed: false, fm_task_phases: [],
    fm_task_steps: minutes.map((value, position) => ({
      id: `${id}-s${String(position)}`, task_id: id, title: `${id}の一歩${String(position + 1)}`, minutes: value, position, done_at: null,
    })),
  };
}

/** 工程ごとに重さが違う、位置の順に並んだ歩を持つタスク。 */
function phased(id: string, dueAt: string | null, phases: readonly (readonly [TaskWithSteps["load"], number])[]): TaskWithSteps {
  const result = task(id, dueAt, [], "heavy");
  let position = 0;
  phases.forEach(([load, count], index) => {
    const phaseId = `00000000-0000-4000-8000-00000000000${String(index)}`;
    result.fm_task_phases.push({
      id: phaseId, task_id: id, phase_key: `p${String(index)}x`, title: `P${String(index)}`, todo: "",
      minutes: count * 25, base_minutes: count * 25, load, position: index, skipped: false,
    });
    for (let step = 0; step < count; step += 1) {
      result.fm_task_steps.push({
        id: `${id}-p${String(index)}-${String(step)}`, task_id: id, phase_id: phaseId, title: `P${String(index)}(${String(step + 1)})`,
        minutes: 25, position, done_at: null,
      });
      position += 1;
    }
  });
  return result;
}

const steps = (count: number) => Array.from({ length: count }, () => 25);
const base: DayPlanInput = {
  now: "2026-12-11T09:00:00+09:00", timeZone, profile, level: "steady", score: 60, events: [], sleep: [], tasks: [],
};
const future = { through: "2026-12-25", busy: [] };
type Plan = Awaited<ReturnType<typeof buildDayPlan>>;
const focusOf = (plan: Plan) => plan.blocks.filter((block) => block.kind === "focus");
const taskMinutes = (plan: Plan, id: string) =>
  focusOf(plan).filter((block) => block.taskId === id).reduce((sum, block) => sum + (block.end - block.start) / 60_000, 0);
const sleptShort = [{
  date: "2026-12-11", start: "2026-12-11T01:00:00+09:00", end: "2026-12-11T07:00:00+09:00", asleepMinutes: 360,
}];

describe("寝不足の日の午後(昼寝の候補が出る時間帯)", () => {
  it("昼寝の候補に左右されず、締切の近いタスクが今日のブロックに残り、spread の今日の分と一致する", async () => {
    const tasks = [task("a", "2026-12-15T18:00:00+09:00", steps(4))];
    const plan = await buildDayPlan({ ...base, now: "2026-12-11T13:00:00+09:00", sleep: sleptShort, tasks, future });
    expect(plan.sleepDebtMinutes).toBeGreaterThanOrEqual(60);
    expect(taskMinutes(plan, "a")).toBeGreaterThan(0);
    expect(plan.spread?.[0]?.days.find((day) => day.date === "2026-12-11")?.minutes ?? 0).toBe(taskMinutes(plan, "a"));
  });
});

describe("同じタスクの歩の順", () => {
  const heavyFirst = [["heavy", 2], ["normal", 2], ["light", 2]] as const;
  const heavySecond = [["normal", 2], ["heavy", 2], ["light", 2]] as const;
  const order = (plan: Plan) => focusOf(plan).map((block) => block.stepId);
  const inPositionOrder = (plan: Plan, source: TaskWithSteps) => {
    const placed = order(plan).filter((id, i, ids) => id !== ids[i - 1]);
    expect(placed.length).toBeGreaterThan(1);
    expect(placed).toEqual(source.fm_task_steps.slice(0, placed.length).map((step) => step.id));
  };

  it.each([
    ["段階が low", { level: "low", score: 20 }, heavyFirst],
    ["段階が good", { level: "good", score: 90 }, heavySecond],
    ["睡眠の軸が low", { level: "steady", score: 60, axes: { sleep: "low" } }, heavyFirst],
  ] as const)("%s の日も、工程ごとの重さにかかわらず位置の順に置く(future なし)", async (_label, condition, phases) => {
    const source = phased("slides", "2026-12-20T18:00:00+09:00", phases);
    inPositionOrder(await buildDayPlan({ ...base, ...condition, tasks: [source] }), source);
  });

  it("future ありの low の日も、今日の先頭の歩から置く", async () => {
    const source = phased("slides", "2026-12-20T18:00:00+09:00", heavyFirst);
    const plan = await buildDayPlan({ ...base, level: "low", score: 20, tasks: [source], future });
    expect(order(plan)[0]).toBe(source.fm_task_steps[0]?.id);
  });
});

describe("5分に満たない区間と窓", () => {
  it("今日の分が数分のタスクが並んでも、窓が刻まれず 09:00 から置ける", async () => {
    const tasks = ["a", "b", "c", "d", "e", "f"].map((id, index) =>
      task(id, `2026-12-${String(20 + index)}T18:00:00+09:00`, [25]));
    const plan = await buildDayPlan({ ...base, tasks, future });
    expect(focusOf(plan)[0]?.start).toBe(Date.parse("2026-12-11T09:00:00+09:00"));
    expect(plan.slotContext.days[0]?.focus[0]?.start).toBe(base.now);
  });
});

describe("spread の今日の分", () => {
  it("締切超過を通知しながら、spread の今日の分は実際に置いた集中の分数と一致し、入らない分は unplaced に出る", async () => {
    const tasks = [
      task("late1", "2026-12-10T18:00:00+09:00", steps(6)),
      task("late2", "2026-12-10T19:00:00+09:00", steps(6)),
      task("a", "2026-12-12T18:00:00+09:00", steps(16)),
    ];
    const plan = await buildDayPlan({ ...base, tasks, easeToday: true, future });
    for (const item of plan.spread ?? []) {
      const today = item.days.find((day) => day.date === "2026-12-11")?.minutes ?? 0;
      expect(today).toBe(taskMinutes(plan, item.taskId));
      const total = item.days.reduce((sum, day) => sum + day.minutes, 0) + item.unplacedMinutes;
      expect(total).toBe(item.remainingMinutes);
    }
    expect(plan.spread?.find(item => item.taskId === "late1")).toMatchObject({ days: [], unplacedMinutes: 150 });
    expect(plan.decision.outlooks.slice(0, 2).map(o => o.outlook)).toEqual(["overdue", "overdue"]);
  });

  it("今日の空きが少ないとき、置けなかった分を今日の分に数えない", async () => {
    const tasks = [task("a", "2026-12-12T18:00:00+09:00", steps(16))];
    const plan = await buildDayPlan({
      ...base, tasks, easeToday: true, future,
      events: [{ start: "2026-12-11T10:40:00+09:00", end: "2026-12-11T23:59:00+09:00", title: "" }],
    });
    const item = plan.spread?.[0];
    expect(item?.days[0]).toEqual({
      date: "2026-12-11", actionCount: focusOf(plan).length, minutes: taskMinutes(plan, "a"),
      steps: focusOf(plan).map(block => ({ actionId: block.stepId, minutes: (block.end - block.start) / 60_000, continued: false })),
    });
    expect(taskMinutes(plan, "a")).toBe(85);
    expect(focusOf(plan).at(-1)?.end).toBe(Date.parse("2026-12-11T10:35:00+09:00"));
  });
});

describe("歩の無い締切つきタスク", () => {
  it("future があっても、仮の25分の歩を今日に置き、spread の今日の分と一致する", async () => {
    const plan = await buildDayPlan({ ...base, tasks: [task("a", "2026-12-14T18:00:00+09:00", [])], future });
    expect(taskMinutes(plan, "a")).toBe(25);
    expect(plan.spread?.[0]?.days.find((day) => day.date === "2026-12-11")?.minutes ?? 0).toBe(25);
  });
});
