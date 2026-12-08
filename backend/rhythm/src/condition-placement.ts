import { isHeavyLoad, type TaskLoad } from "./task-estimates.js";
import { MINUTE } from "./time.js";

export const STEP_MINUTES = 25;
export const BREAK_MINUTES = 5;
const NEAR_DEADLINE_MS = 48 * 60 * MINUTE;

const placementByLevel = {
  low: { maxFocusBlocks: 6, heavyPlacement: "later" },
  steady: { maxFocusBlocks: 10, heavyPlacement: "unchanged" },
  good: { maxFocusBlocks: 12, heavyPlacement: "earlier" },
} as const;

export type PlacementLevel = keyof typeof placementByLevel;
export type PlacementReasonKey = "low_heavy_later" | "good_heavy_morning";

export function capacityFor(level: PlacementLevel | null | undefined, score: number | null | undefined) {
  const effectiveLevel = Number.isFinite(score) ? level ?? "steady" : "steady";
  const policy: { maxFocusBlocks: number; heavyPlacement: (typeof placementByLevel)[PlacementLevel]["heavyPlacement"] } = placementByLevel[effectiveLevel];
  const low = effectiveLevel === "low";
  return {
    level: effectiveLevel,
    ...policy,
    blockMinutes: STEP_MINUTES,
    maxFocusMinutes: policy.maxFocusBlocks * STEP_MINUTES,
    breakMinutes: low ? 10 : BREAK_MINUTES,
    longBreakEvery: low ? 2 : 4,
    longBreakMinutes: low ? 20 : 15,
  };
}

export type PlacementCapacity = ReturnType<typeof capacityFor>;

interface PlacementTask {
  load: TaskLoad;
  dueAt: number | null;
}

const priority = { nearDeadline: 0, earlier: 1, unchanged: 2, later: 3 };

function placementFor(task: PlacementTask, capacity: PlacementCapacity, now: number): keyof typeof priority {
  if (task.dueAt !== null && task.dueAt <= now + NEAR_DEADLINE_MS) return "nearDeadline";
  if (capacity.level === "low" && task.load === "light") return "earlier";
  return isHeavyLoad(task.load) ? capacity.heavyPlacement : "unchanged";
}

export function isHeavyDeferred(task: PlacementTask, capacity: PlacementCapacity, now: number): boolean {
  return placementFor(task, capacity, now) === "later";
}

export function isHeavyPromoted(task: PlacementTask, capacity: PlacementCapacity, now: number): boolean {
  return capacity.heavyPlacement === "earlier" && placementFor(task, capacity, now) === "earlier";
}

export function compareDeadlines(a: PlacementTask, b: PlacementTask): number {
  return a.dueAt === b.dueAt ? 0 : (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity);
}

export function orderForCondition<T extends PlacementTask>(tasks: readonly T[], capacity: PlacementCapacity, now: number): T[] {
  return [...tasks].sort((a, b) =>
    priority[placementFor(a, capacity, now)] - priority[placementFor(b, capacity, now)]
    || compareDeadlines(a, b));
}
