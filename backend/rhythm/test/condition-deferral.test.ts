import { describe, expect, it } from "vitest";
import { buildPlan, type RhythmInput } from "../src/index.js";
import { student } from "./fixtures.js";

const at = (day: number, time: string) => `2026-11-0${String(day)}T${time}:00+09:00`;
const heavy = { id: "report", title: "原稿", remainingActions: 2, load: 5, dueAt: at(3, "17:00") };
const later = { start: at(3, "13:00"), end: at(3, "14:00") };
const policy = { leisureMinutes: 0, bufferRatio: 0, signals: {
  selfRating: 5, hrv: { today: null, baseline: [] }, restingHr: { today: null, baseline: [] },
} };
function day(overrides: Partial<RhythmInput> = {}) {
  return student({ now: at(2, "09:00"), events: [], sleep: [], tasks: [heavy],
    protection: policy, futureAvailability: { knownThrough: at(4, "00:00"), intervals: [later] }, ...overrides });
}

describe("condition-aware deferral", () => {
  it("only reports a deadline-safe deferral when the protection policy is active", async () => {
    const unadjusted = await buildPlan(day({ protection: undefined }));
    expect(unadjusted.slots.some(slot => slot.chosen?.taskId === heavy.id)).toBe(true);
    const plan = await buildPlan(day());
    expect(plan.lifeDefense?.deferredHeavyTaskIds).toEqual([heavy.id]);
    expect(plan.slots.some(slot => slot.chosen?.taskId === heavy.id)).toBe(false);
    expect(plan.deadlineAllocations?.[0]).toMatchObject({ todayActions: 0, unplacedActions: 0,
      dueAt: heavy.dueAt, days: [{ date: "2026-11-03", actionCount: 2 }] });
    expect(plan.deadlineAllocations?.[0]?.reason).toContain("今日の負荷");
  });

  it("keeps dated work today when no future calendar can establish an alternative", async () => {
    const plan = await buildPlan(day({ futureAvailability: undefined }));
    expect(plan.lifeDefense?.deferredHeavyTaskIds).toEqual([]);
    expect(plan.slots.some(slot => slot.chosen?.taskId === heavy.id)).toBe(true);
  });

  it("keeps a person's accepted time and never labels it as a deferral", async () => {
    const pin = { targetId: "accepted", taskId: heavy.id, kind: "task", action: "move",
      originalStart: at(2, "10:00"), originalEnd: at(2, "10:25"), start: at(2, "14:00"), end: at(2, "14:25") } as const;
    const plan = await buildPlan(day({ adjustments: [pin] }));
    expect(plan.slots.find(slot => slot.targetId === pin.targetId)?.chosen).toMatchObject({
      taskId: heavy.id, start: pin.start, end: pin.end,
    });
    expect(plan.lifeDefense?.deferredHeavyTaskIds).toEqual([]);
  });
});
