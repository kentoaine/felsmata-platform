import type { DeadlineAllocation, PlanChange } from "./types.js";

function placement(allocation: DeadlineAllocation) {
  return allocation.days.map((day) => `${day.date}:${String(day.actionCount)}`).join(",");
}

/** What differs between two allocations of the same owner. Identical placements produce nothing. */
export function planChanges(before: DeadlineAllocation[], after: DeadlineAllocation[]): PlanChange[] {
  const previous = new Map(before.map((item) => [item.taskId, item]));
  const changed = after.flatMap((item): PlanChange[] => {
    const old = previous.get(item.taskId);
    previous.delete(item.taskId);
    const todayBefore = old?.todayActions ?? 0;
    const change = { taskId: item.taskId, todayBefore, todayAfter: item.todayActions, reason: item.reason };
    if (!old) return [{ ...change, kind: "added" }];
    if (item.todayActions > todayBefore) return [{ ...change, kind: "more_today" }];
    if (item.todayActions < todayBefore) return [{ ...change, kind: "less_today" }];
    return placement(item) === placement(old) ? [] : [{ ...change, kind: "moved" }];
  });
  const removed = [...previous.values()].map((item): PlanChange =>
    ({ taskId: item.taskId, kind: "removed", todayBefore: item.todayActions, todayAfter: 0, reason: null }));
  return [...changed, ...removed];
}
