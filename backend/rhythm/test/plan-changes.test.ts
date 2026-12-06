import { describe, expect, it } from "vitest";
import { planChanges } from "../src/plan-changes.js";
import type { DeadlineAllocation } from "../src/types.js";

function allocation(taskId: string, todayMinutes: number, date = "2026-12-06"): DeadlineAllocation {
  return {
    taskId, dueAt: "2026-12-10T00:00:00Z", remainingMinutes: 120, todayMinutes,
    days: [{ date, minutes: 120 - todayMinutes }], unplacedMinutes: 0, horizonComplete: true, reason: `${taskId} reason`,
  };
}

describe("planChanges", () => {
  it("returns nothing when the placement is unchanged", () => {
    expect(planChanges([allocation("a", 30)], [allocation("a", 30)])).toEqual([]);
  });

  it("reports each difference with the new reason", () => {
    const changes = planChanges(
      [allocation("a", 30), allocation("b", 60), allocation("c", 20), allocation("d", 10)],
      [allocation("a", 45), allocation("b", 15), allocation("c", 20, "2026-12-07"), allocation("e", 25)],
    );
    expect(changes.map((c) => [c.taskId, c.kind, c.todayBefore, c.todayAfter, c.reason])).toEqual([
      ["a", "more_today", 30, 45, "a reason"],
      ["b", "less_today", 60, 15, "b reason"],
      ["c", "moved", 20, 20, "c reason"],
      ["e", "added", 0, 25, "e reason"],
      ["d", "removed", 10, 0, null],
    ]);
  });
});
