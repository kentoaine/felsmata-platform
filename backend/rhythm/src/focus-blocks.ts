import {
  compareDeadlines, isHeavyDeferred, isHeavyPromoted, orderForCondition, type PlacementCapacity, type PlacementReasonKey,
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
  restEnd: number;
  restMinutes: number;
}

function placeFocus(step: PendingStep, start: number, windowEnd: number, restMinutes: number): PlacedFocus {
  const end = start + step.minutes * MINUTE;
  return { step, start, end, restEnd: Math.min(windowEnd, end + restMinutes * MINUTE), restMinutes };
}

function adjustHeavyPlacement(
  focus: PlacedFocus[], windows: FreeWindow[], capacity: PlacementCapacity, now: number, noon: number,
): { focus: PlacedFocus[]; reasonKey?: PlacementReasonKey } {
  if (capacity.heavyPlacement !== "later") {
    const morningHeavy = focus.some((slot) => slot.start < noon && isHeavyPromoted(slot.step, capacity, now));
    return morningHeavy ? { focus, reasonKey: "good_heavy_morning" } : { focus };
  }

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
  let placedLater = false;
  let earlierLightWork = false;
  const adjusted: PlacedFocus[] = [];
  for (const { slot, last, deferred } of latest) {
    if (!deferred) {
      cursor = slot.restEnd;
      earlierLightWork ||= slot.step.load !== "heavy";
      adjusted.push(slot);
      continue;
    }
    const from = Math.max(cursor, slot.start, Math.min(noon, last.start));
    const durationWithRest = slot.restEnd - slot.start;
    const window = windows.find(({ start, end }) => Math.max(start, from) + durationWithRest <= end);
    const placed = window ? placeFocus(slot.step, Math.max(from, window.start), window.end, slot.restMinutes) : last;
    cursor = placed.restEnd;
    placedLater ||= placed.start > slot.start || earlierLightWork;
    adjusted.push(placed);
  }
  return placedLater ? { focus: adjusted, reasonKey: "low_heavy_later" } : { focus: adjusted };
}

export function placeBlocks(input: {
  now: number;
  noon: number;
  windows: FreeWindow[];
  steps: PendingStep[];
  capacity: PlacementCapacity;
}): { blocks: Block[]; reasonKey?: PlacementReasonKey } {
  const { capacity, now, noon } = input;
  const ordered = orderForCondition(input.steps, capacity, now);
  const afternoon = capacity.heavyPlacement === "earlier"
    ? [...input.steps].sort(compareDeadlines)
    : ordered;
  const scheduled = new Set<PendingStep>();
  const spent = new Map<string, number>();
  const focus: PlacedFocus[] = [];
  const windows = [...input.windows].sort((a, b) => a.start - b.start);
  let focusMinutes = 0;

  for (const window of windows) {
    let cursor = Math.max(window.start, now);
    while (focus.length < capacity.maxFocusBlocks) {
      const candidates = cursor < noon ? ordered : afternoon;
      const step = candidates.find((candidate) =>
        !scheduled.has(candidate) && candidate.minutes <= capacity.blockMinutes
        && (spent.get(candidate.taskId) ?? 0) + candidate.minutes <= candidate.todayBudgetMinutes
        && focusMinutes + candidate.minutes <= capacity.maxFocusMinutes
        && cursor + candidate.minutes * MINUTE <= window.end);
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
  const adjusted = adjustHeavyPlacement(focus, windows, capacity, now, noon);
  const blocks: Block[] = [];
  for (const { step, start, end, restEnd } of adjusted.focus) {
    blocks.push({ kind: "focus", start, end, taskId: step.taskId, stepId: step.stepId, title: step.stepTitle || step.taskTitle });
    if (restEnd > end) blocks.push({ kind: "break", start: end, end: restEnd, title: "休憩" });
  }
  return adjusted.reasonKey ? { blocks, reasonKey: adjusted.reasonKey } : { blocks };
}
