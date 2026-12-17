import { describe, expect, it } from "vitest";
import { planChanges } from "../src/plan-changes.js";
import type { DeadlineAllocation } from "../src/types.js";

function allocation(taskId: string, todayActions: number, date = "2026-12-06"): DeadlineAllocation {
  return {
    taskId, dueAt: "2026-12-10T00:00:00Z", remainingActions: 24, todayActions,
    days: [{ date, actionCount: 24 - todayActions }], unplacedActions: 0, horizonComplete: true, reason: `${taskId} reason`,
  };
}

describe("planChanges", () => {
  it("returns nothing when the placement is unchanged", () => {
    expect(planChanges([allocation("a", 6)], [allocation("a", 6)])).toEqual([]);
  });

  it("reports each difference with the new reason", () => {
    const changes = planChanges(
      [allocation("a", 6), allocation("b", 12), allocation("c", 4), allocation("d", 2)],
      [allocation("a", 9), allocation("b", 3), allocation("c", 4, "2026-12-07"), allocation("e", 5)],
    );
    expect(changes.map((c) => [c.taskId, c.kind, c.todayBefore, c.todayAfter, c.reason])).toEqual([
      ["a", "more_today", 6, 9, "a reason"],
      ["b", "less_today", 12, 3, "b reason"],
      ["c", "moved", 4, 4, "c reason"],
      ["e", "added", 0, 5, "e reason"],
      ["d", "removed", 2, 0, null],
    ]);
  });
});
