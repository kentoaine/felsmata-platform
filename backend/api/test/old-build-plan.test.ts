import { expect, it } from "vitest";
import { buildDayPlan, type DayPlanInput } from "../src/planning/day-plan";
import { fakeNode } from "./tasks/fake-task-tree";
import { oldDayPlan } from "./old-build-models";
import { instant, studentDay } from "./planning/student-day";
import { taskRow } from "./tasks/task-tree-api";

function input(): DayPlanInput {
  const task = taskRow({ due_at: instant("16:00") });
  fakeNode(task, "骨子", { minutes: 5, minutes_source: "stated", position: 0 });
  fakeNode(task, "本文", { minutes: 45, minutes_source: "stated", position: 1 });
  const { profile, now, timeZone, events } = studentDay("09:00", "unknown");
  return { profile, now, timeZone, events, sleep: [], tasks: [task] };
}

it.each([["low", 20], ["steady", 60], ["good", 90]] as const)(
  "旧入力の段階が%sで、future と easeToday なしでも0.2.0の分割した集中・次の行動を読める", async (level, score) => {
    const plan = await buildDayPlan({ ...input(), level, score });
    const legacy = oldDayPlan.parse(JSON.parse(JSON.stringify(plan)));
    expect(legacy.level).toBe(level);
    expect(legacy).not.toHaveProperty("spread");
    expect(legacy.actionCount).toBe(2);
    expect(legacy.pacing.eased).toBe(false);
    expect(legacy.nextAction).toEqual(plan.nextAction);
    expect(legacy.blocks.map(b => [b.title, (b.end - b.start) / 60_000])).toEqual([["骨子", 5], ["本文", 25], ["本文", 20]]);
    expect(legacy.nextAction).toMatchObject({ title: "骨子", start: legacy.blocks[0]?.start, nodeId: legacy.blocks[0]?.stepId });
    expect(legacy.events).toEqual(plan.events);
  });

it("連続50分の後の休憩を0.2.0でも読める", async () => {
  const plan = await buildDayPlan({ ...input(), events: [] });
  const legacy = oldDayPlan.parse(JSON.parse(JSON.stringify(plan)));
  expect(legacy.blocks.map(b => [b.title, (b.end - b.start) / 60_000])).toEqual([["骨子", 5], ["本文", 45], ["休憩", 10]]);
});

it("0.2.0向けの個数と理由を残し、5分の行動を分数にも反映する", async () => {
  const task = taskRow({ due_at: instant("16:00") });
  fakeNode(task, "返信", { minutes: 5, minutes_source: "stated" });
  const plan = await buildDayPlan({ ...input(), tasks: [task], future: { through: "2026-12-08", busy: [] },
    timePreferences: [{ created_at: instant("07:00"), context: { load: "any", stance: "suits", weekdays: null, startMinute: 540, endMinute: 600 } }] });
  const legacy = oldDayPlan.parse(JSON.parse(JSON.stringify(plan)));
  expect(legacy.reasonKey).toBe("time_suits");
  expect(legacy.spread).toEqual([{
    taskId: task.id, dueAt: task.due_at, remainingMinutes: 5, unplacedMinutes: 0, horizonComplete: true,
    remainingActions: 1, todayActions: 1, unplacedActions: 0, days: [{ date: plan.date, actionCount: 1, minutes: 5 }],
  }]);
});
