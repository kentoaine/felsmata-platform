import { describe, expect, it } from "vitest";
import { buildDayPlan } from "../src/day-plan";
import type { ProfileRow, TaskWithSteps } from "../src/models";

/**
 * 旧ビルド(future も easeToday も送らない)の応答。旧一歩の15分を含め、全行動を25分枠に置いた応答の型と時刻を固定する。
 * 区間は [kind, start, end, taskId, stepId]。
 */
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
      id: `${id}-s${String(position)}`, task_id: id, title: `${id}の${String(position + 1)}`, minutes: value, position, done_at: null,
    })),
  };
}

const tasks = [
  task("a", "2026-12-14T18:00:00+09:00", [25, 25, 25, 25, 25, 25], "heavy"),
  task("b", null, [25, 25, 15]),
  task("c", "2026-12-12T10:00:00+09:00", [25, 25, 25], "light"),
  task("d", "2026-12-10T10:00:00+09:00", [25, 25, 25]),
];

const expected = {
  low: {
    reasonKey: null,
    blocks: [
      ["focus", 1796947200000, 1796948700000, "d", "d-s0"],
      ["break", 1796948700000, 1796949300000, null, null],
      ["focus", 1796949300000, 1796950800000, "d", "d-s1"],
      ["break", 1796950800000, 1796952000000, null, null],
      ["focus", 1796952000000, 1796953500000, "c", "c-s0"],
      ["break", 1796953500000, 1796954100000, null, null],
      ["focus", 1796954100000, 1796955600000, "c", "c-s1"],
      ["break", 1796955600000, 1796956200000, null, null],
      ["focus", 1796958000000, 1796959500000, "b", "b-s0"],
      ["break", 1796959500000, 1796960100000, null, null],
      ["focus", 1796960100000, 1796961600000, "b", "b-s1"],
    ],
  },
  steady: {
    reasonKey: null,
    blocks: [
      ["focus", 1796947200000, 1796948700000, "d", "d-s0"],
      ["break", 1796948700000, 1796949000000, null, null],
      ["focus", 1796949000000, 1796950500000, "d", "d-s1"],
      ["break", 1796950500000, 1796950800000, null, null],
      ["focus", 1796950800000, 1796952300000, "c", "c-s0"],
      ["break", 1796952300000, 1796952600000, null, null],
      ["focus", 1796952600000, 1796954100000, "c", "c-s1"],
      ["break", 1796954100000, 1796955000000, null, null],
      ["focus", 1796958000000, 1796959500000, "a", "a-s0"],
      ["break", 1796959500000, 1796959800000, null, null],
      ["focus", 1796959800000, 1796961300000, "a", "a-s1"],
      ["break", 1796961300000, 1796961600000, null, null],
      ["focus", 1796968800000, 1796970300000, "b", "b-s0"],
      ["break", 1796970300000, 1796970600000, null, null],
      ["focus", 1796970600000, 1796972100000, "b", "b-s1"],
      ["break", 1796972100000, 1796973000000, null, null],
    ],
  },
  good: {
    reasonKey: null,
    blocks: [
      ["focus", 1796947200000, 1796948700000, "d", "d-s0"],
      ["break", 1796948700000, 1796949000000, null, null],
      ["focus", 1796949000000, 1796950500000, "d", "d-s1"],
      ["break", 1796950500000, 1796950800000, null, null],
      ["focus", 1796950800000, 1796952300000, "c", "c-s0"],
      ["break", 1796952300000, 1796952600000, null, null],
      ["focus", 1796952600000, 1796954100000, "c", "c-s1"],
      ["break", 1796954100000, 1796955000000, null, null],
      ["focus", 1796958000000, 1796959500000, "a", "a-s0"],
      ["break", 1796959500000, 1796959800000, null, null],
      ["focus", 1796959800000, 1796961300000, "a", "a-s1"],
      ["break", 1796961300000, 1796961600000, null, null],
      ["focus", 1796968800000, 1796970300000, "b", "b-s0"],
      ["break", 1796970300000, 1796970600000, null, null],
      ["focus", 1796970600000, 1796972100000, "b", "b-s1"],
      ["break", 1796972100000, 1796973000000, null, null],
    ],
  },
} as const;

describe("旧ビルドの今日の計画", () => {
  it.each([["low", 20], ["steady", 60], ["good", 90]] as const)("段階が %s の日は、future と easeToday なしで旧形式の集中と休憩を返す", async (level, score) => {
    const plan = await buildDayPlan({
      now: "2026-12-11T09:00:00+09:00", timeZone: "Asia/Tokyo", profile, level, score, sleep: [], tasks,
      events: [{ start: "2026-12-11T13:00:00+09:00", end: "2026-12-11T15:00:00+09:00", title: "ゼミ" }],
    });
    expect({
      reasonKey: plan.reasonKey ?? null,
      blocks: plan.blocks.map((block) => [block.kind, block.start, block.end, block.taskId ?? null, block.stepId ?? null]),
    }).toEqual(expected[level]);
    expect(plan).not.toHaveProperty("spread");
  });
});
