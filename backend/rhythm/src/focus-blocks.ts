import {
  capacityFor, compareDeadlines, isHeavyDeferred, isHeavyPromoted, orderForCondition, type PlacementCapacity, type PlacementReasonKey,
} from "./condition-placement.js";
import type { TaskLoad } from "./task-estimates.js";
import { MINUTE } from "./time.js";

export interface FreeWindow {
  start: number;
  end: number;
}

export interface PendingStep {
  taskId: string;
  stepId: string;
  taskTitle: string;
  stepTitle: string;
  minutes: number;
  load: TaskLoad;
  dueAt: number | null;
  todayBudgetMinutes: number;
  earliestWindowStart?: number;
}

export interface Block {
  kind: "focus" | "break";
  start: number;
  end: number;
  taskId?: string;
  stepId?: string;
  title: string;
}

interface PlacedFocus {
  step: PendingStep;
  start: number;
  end: number;
  windowEnd: number;
  restEnd: number;
  restMinutes: number;
}

function placeFocus(step: PendingStep, start: number, windowEnd: number, restMinutes: number): PlacedFocus {
  const end = start + step.minutes * MINUTE;
  return { step, start, end, windowEnd, restEnd: Math.min(windowEnd, end + restMinutes * MINUTE), restMinutes };
}

function deferHeavyFocus(
  focus: PlacedFocus[], windows: FreeWindow[], capacity: PlacementCapacity, now: number, noon: number,
): PlacedFocus[] {
  const backwards = [...windows].reverse();
  let nextStart = Infinity;
  const latest = [...focus].reverse().map((slot) => {
    const deferred = isHeavyDeferred(slot.step, capacity, now);
    let last = slot;
    if (deferred) {
      const restToKeep = slot.restEnd - slot.end;
      for (const window of backwards) {
        const restBeforeNext = nextStart < window.end ? slot.restMinutes * MINUTE : 0;
        const latestEnd = Math.min(window.end - restToKeep, nextStart - restBeforeNext);
        const start = latestEnd - slot.step.minutes * MINUTE;
        if (start < Math.max(window.start, slot.start)) continue;
        last = placeFocus(slot.step, start, window.end, slot.restMinutes);
        break;
      }
    }
    nextStart = last.start;
    return { slot, last, deferred };
  }).reverse();

  let cursor = now;
  const adjusted: PlacedFocus[] = [];
  for (const { slot, last, deferred } of latest) {
    if (!deferred) {
      cursor = slot.restEnd;
      adjusted.push(slot);
      continue;
    }
    const from = Math.max(cursor, slot.start, Math.min(noon, last.start));
    const durationWithRest = slot.restEnd - slot.start;
    const window = windows.find(({ start, end }) => Math.max(start, from) + durationWithRest <= end);
    const placed = window ? placeFocus(slot.step, Math.max(from, window.start), window.end, slot.restMinutes) : last;
    cursor = placed.restEnd;
    adjusted.push(placed);
  }
  return adjusted;
}

interface PlacementInput {
  now: number;
  noon: number;
  windows: FreeWindow[];
  steps: PendingStep[];
  capacity: PlacementCapacity;
  score?: number | null;
}

function scheduleFocus({ capacity, now, noon, steps, windows }: PlacementInput): PlacedFocus[] {
  const ordered = orderForCondition(steps, capacity, now);
  const afternoon = capacity.heavyPlacement === "earlier"
    ? [...steps].sort(compareDeadlines)
    : ordered;
  const scheduled = new Set<PendingStep>();
  const orderIndex = new Map(steps.map((step, index) => [step, index]));
  const spent = new Map<string, number>();
  const focus: PlacedFocus[] = [];
  let focusMinutes = 0;

  for (const window of windows) {
    let cursor = Math.max(window.start, now);
    while (focus.length < capacity.maxFocusBlocks) {
      const candidates = cursor < noon ? ordered : afternoon;
      const fits = (candidate: PendingStep) =>
        !scheduled.has(candidate) && candidate.minutes <= capacity.blockMinutes
        && (candidate.earliestWindowStart === undefined || window.start >= candidate.earliestWindowStart)
        && (spent.get(candidate.taskId) ?? 0) + candidate.minutes <= candidate.todayBudgetMinutes
        && focusMinutes + candidate.minutes <= capacity.maxFocusMinutes
        && cursor + candidate.minutes * MINUTE <= window.end;
      // 同じタスクでは、置ける前の歩があるうちは後ろの歩を選ばない(重さで並べ替えても、歩の順は入力の順)。
      const step = candidates.find((candidate) => fits(candidate) && !steps.some((other) =>
        other.taskId === candidate.taskId && (orderIndex.get(other) ?? 0) < (orderIndex.get(candidate) ?? 0) && fits(other)));
      if (!step) break;
      scheduled.add(step);
      const rest = (focus.length + 1) % capacity.longBreakEvery === 0 ? capacity.longBreakMinutes : capacity.breakMinutes;
      const slot = placeFocus(step, cursor, window.end, rest);
      focus.push(slot);
      spent.set(step.taskId, (spent.get(step.taskId) ?? 0) + step.minutes);
      focusMinutes += step.minutes;
      cursor = slot.restEnd;
    }
  }
  return focus;
}

function startWithoutPriorBreaks(slot: PlacedFocus, focus: PlacedFocus[]): number {
  let start = slot.start;
  for (const prior of focus) {
    if (prior === slot) break;
    if (prior.windowEnd === slot.windowEnd) start -= prior.restEnd - prior.end;
  }
  return start;
}

function startsLater(slot: PlacedFocus, focus: PlacedFocus[], other: PlacedFocus, otherFocus: PlacedFocus[]): boolean {
  return slot.start > other.start && (slot.windowEnd !== other.windowEnd
    || startWithoutPriorBreaks(slot, focus) > startWithoutPriorBreaks(other, otherFocus));
}

function placementReason(input: PlacementInput, focus: PlacedFocus[]): PlacementReasonKey | undefined {
  const { capacity, now, noon } = input;
  if (capacity.heavyPlacement === "unchanged" || (capacity.level === "steady" && !capacity.shortSleep)) return undefined;
  const steady = scheduleFocus({ ...input, capacity: capacityFor("steady", input.score) });
  for (const [index, slot] of focus.entries()) {
    const usualIndex = steady.findIndex(({ step }) => step === slot.step);
    const usual = steady[usualIndex];
    if (isHeavyDeferred(slot.step, capacity, now) && usual) {
      if (index > usualIndex || startsLater(slot, focus, usual, steady)) return capacity.shortSleep ? "sleep_heavy_later" : "low_heavy_later";
    }
    if (slot.start < noon && isHeavyPromoted(slot.step, capacity, now)) {
      const promoted = usual ? index < usualIndex || startsLater(usual, steady, slot, focus) : index < steady.length;
      if (promoted) return "good_heavy_morning";
    }
  }
  return undefined;
}

export function placeBlocks(input: PlacementInput): { blocks: Block[]; reasonKey?: PlacementReasonKey } {
  const windows = [...input.windows].sort((a, b) => a.start - b.start);
  const sortedInput = { ...input, windows };
  const initial = scheduleFocus(sortedInput);
  const { capacity, now, noon } = input;
  const focus = capacity.heavyPlacement === "later" ? deferHeavyFocus(initial, windows, capacity, now, noon) : initial;
  const reasonKey = placementReason(sortedInput, focus);
  const blocks: Block[] = [];
  for (const { step, start, end, restEnd } of focus) {
    blocks.push({ kind: "focus", start, end, taskId: step.taskId, stepId: step.stepId, title: step.stepTitle || step.taskTitle });
    if (restEnd > end) blocks.push({ kind: "break", start: end, end: restEnd, title: "休憩" });
  }
  return reasonKey ? { blocks, reasonKey } : { blocks };
}
