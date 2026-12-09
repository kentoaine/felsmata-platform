import type { ConditionAxes } from "./condition-axes.js";
import { isHeavyLoad, type TaskLoad } from "./task-estimates.js";
import { MINUTE } from "./time.js";

export const STEP_MINUTES = 25;
export const BREAK_MINUTES = 5;
const NEAR_DEADLINE_MS = 48 * 60 * MINUTE;
const PACKED_DAY_MAX_FOCUS_BLOCKS = 6;

const placementByLevel = {
  low: { maxFocusBlocks: 6, heavyPlacement: "later" },
  steady: { maxFocusBlocks: 10, heavyPlacement: "unchanged" },
  good: { maxFocusBlocks: 12, heavyPlacement: "earlier" },
} as const;

export type PlacementLevel = keyof typeof placementByLevel;
export type PlacementReasonKey = "low_heavy_later" | "good_heavy_morning" | "sleep_heavy_later";

/**
 * 段階に加えて軸ごとの段階を効かせる。
 * - 睡眠が短めの日は、全体の段階にかかわらず重い作業を後半に置き、休憩を長めにする。
 * - 回復の傾向がふだんより低めの日は休憩を長めにし、重い作業を前半に寄せない。
 * - 予定のゆとりがほぼない日は、集中の数を低めの日と同じ上限にする。
 */
export function capacityFor(level: PlacementLevel | null | undefined, score: number | null | undefined, axes: ConditionAxes = {}) {
  const known = Number.isFinite(score);
  const effectiveLevel = known ? level ?? "steady" : "steady";
  const policy = placementByLevel[effectiveLevel];
  const shortSleep = known && axes.sleep === "low";
  const lowRecovery = known && axes.recovery === "low";
  const packed = known && axes.schedule === "low";
  const restful = effectiveLevel === "low" || shortSleep || lowRecovery;
  const heavyPlacement = shortSleep ? "later"
    : lowRecovery && policy.heavyPlacement === "earlier" ? "unchanged" : policy.heavyPlacement;
  const maxFocusBlocks = packed ? Math.min(policy.maxFocusBlocks, PACKED_DAY_MAX_FOCUS_BLOCKS) : policy.maxFocusBlocks;
  return {
    level: effectiveLevel,
    maxFocusBlocks,
    heavyPlacement,
    blockMinutes: STEP_MINUTES,
    maxFocusMinutes: maxFocusBlocks * STEP_MINUTES,
    breakMinutes: restful ? 10 : BREAK_MINUTES,
    longBreakEvery: restful ? 2 : 4,
    longBreakMinutes: restful ? 20 : 15,
    ...(shortSleep ? { shortSleep } : {}),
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
  if (capacity.heavyPlacement === "later" && task.load === "light") return "earlier";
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
