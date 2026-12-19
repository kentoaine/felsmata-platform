import type { ConditionAxes } from "./condition-axes.js";
import { isHeavyLoad, type TaskLoad } from "./task-estimates.js";
import { MINUTE } from "./time.js";

export const STEP_MINUTES = 25;
export const BREAK_MINUTES = 5;
export const NEAR_DEADLINE_MS = 48 * 60 * MINUTE;
const PACKED_DAY_MAX_FOCUS_BLOCKS = 6;
const EASED_DAY_MAX_FOCUS_BLOCKS = 4;

const placementByLevel = {
  low: { maxFocusBlocks: 6, heavyPlacement: "later" },
  steady: { maxFocusBlocks: 10, heavyPlacement: "unchanged" },
  good: { maxFocusBlocks: 12, heavyPlacement: "earlier" },
} as const;

export type PlacementLevel = keyof typeof placementByLevel;
export type PlacementReasonKey = "low_heavy_later" | "good_heavy_morning" | "sleep_heavy_later"
  | "time_suits_heavy" | "time_suits_light" | "time_suits" | "time_avoid" | "deadline_over_avoid"
  | "place_suits_heavy" | "place_suits_light" | "place_suits" | "place_avoid";

/**
 * 段階に加えて軸ごとの段階を効かせる。
 * - 睡眠が短めの日は、全体の段階にかかわらず重い作業を後半に置き、休憩を長めにする。
 * - 回復の傾向がふだんより低めの日は休憩を長めにし、重い作業を前半に寄せない。
 * - 予定のゆとりがほぼない日は、集中の数を低めの日と同じ上限にする。
 * - 端末が抑える日と伝えた日（eased）は、理由を問わず集中を最大4回にし、休憩を長めにする。
 *   今日の目安が無い日にも効く。重い作業の位置は動かさない。
 */
export function capacityFor(
  level: PlacementLevel | null | undefined, score: number | null | undefined, axes: ConditionAxes = {},
  options: { eased?: boolean } = {},
) {
  const known = Number.isFinite(score);
  const effectiveLevel = known ? level ?? "steady" : "steady";
  const policy = placementByLevel[effectiveLevel];
  const shortSleep = known && axes.sleep === "low";
  const lowRecovery = known && axes.recovery === "low";
  const packed = known && axes.schedule === "low";
  const eased = options.eased === true;
  const restful = effectiveLevel === "low" || shortSleep || lowRecovery || eased;
  const heavyPlacement = shortSleep ? "later"
    : lowRecovery && policy.heavyPlacement === "earlier" ? "unchanged" : policy.heavyPlacement;
  const packedBlocks = packed ? Math.min(policy.maxFocusBlocks, PACKED_DAY_MAX_FOCUS_BLOCKS) : policy.maxFocusBlocks;
  const maxFocusBlocks = eased ? Math.min(packedBlocks, EASED_DAY_MAX_FOCUS_BLOCKS) : packedBlocks;
  return {
    level: effectiveLevel,
    maxFocusBlocks,
    heavyPlacement,
    blockMinutes: STEP_MINUTES,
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

export function isNearDeadline(dueAt: number | null, now: number): boolean {
  return dueAt !== null && dueAt >= now && dueAt <= now + NEAR_DEADLINE_MS;
}

function placementFor(task: PlacementTask, capacity: PlacementCapacity, now: number): keyof typeof priority {
  if (isNearDeadline(task.dueAt, now) || (task.dueAt !== null && task.dueAt < now)) return "nearDeadline";
  if ((capacity.level === "low" || capacity.shortSleep) && task.load === "light") return "earlier";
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
