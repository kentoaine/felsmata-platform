import {
  capacityFor, compareDeadlines, isHeavyDeferred, isHeavyPromoted, isNearDeadline, orderForCondition, type PlacementCapacity, type PlacementReasonKey,
} from "./condition-placement.js";
import { breakAfter, FOCUS_MS } from "./focus-time.js";
import type { TaskLoad } from "./task-estimates.js";
import { MINUTE } from "./time.js";

export interface FreeWindow {
  start: number;
  end: number;
}

export type FocusWindows = Partial<Record<TaskLoad, { allowed: FreeWindow[]; preferred: FreeWindow[] }>>;

export interface PendingStep {
  taskId: string;
  stepId: string;
  taskTitle: string;
  stepTitle: string;
  load: TaskLoad;
  dueAt: number | null;
  todayActions: number;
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
  const end = start + FOCUS_MS;
  return { step, start, end, windowEnd, restEnd: Math.min(windowEnd, end + restMinutes * MINUTE), restMinutes };
}

function contains(windows: FreeWindow[], slot: PlacedFocus) {
  return windows.some(w => w.start <= slot.start && slot.end <= w.end);
}

function deferHeavyFocus(focus: PlacedFocus[], input: PlacementInput): PlacedFocus[] {
  const { capacity, now, noon } = input;
  const heavy = input.focusWindows?.heavy;
  const windows = heavy?.allowed ?? input.windows;
  const backwards = [...windows].reverse();
  let nextStart = Infinity;
  const latest = [...focus].reverse().map((slot) => {
    const deferred = isHeavyDeferred(slot.step, capacity, now) && !(heavy && contains(heavy.preferred, slot));
    let last = slot;
    if (deferred) {
      const restToKeep = slot.restEnd - slot.end;
      for (const window of backwards) {
        const restBeforeNext = nextStart < window.end ? slot.restMinutes * MINUTE : 0;
        const latestEnd = Math.min(window.end - restToKeep, nextStart - restBeforeNext);
        const start = latestEnd - FOCUS_MS;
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
    const window = windows.find(({ start, end }) => start <= last.start && Math.max(start, from) + durationWithRest <= end);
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
  reserved?: readonly Block[];
  focusWindows?: FocusWindows;
  steps: PendingStep[];
  capacity: PlacementCapacity;
  score?: number | null;
}

type FocusChoice = { step: PendingStep; start: number };
interface DeadlineOptions {
  advance?: number;
  prefer?: boolean;
  select?: (choices: FocusChoice[], index: number) => FocusChoice | undefined;
}

function nextFocus(input: PlacementInput, candidates: PendingStep[], cursor: number, rest: number,
  spent: ReadonlyMap<string, number>, index: number, options: DeadlineOptions) {
  const advance = index < (options.advance ?? 0);
  const choices = candidates.flatMap(step => {
    const times = input.focusWindows?.[step.load];
    const length = FOCUS_MS;
    const { dueAt } = step;
    const urgent = isNearDeadline(dueAt, input.now);
    const needsToday = urgent && step.earliestWindowStart === undefined && !spent.has(step.taskId);
    const deadline = urgent && dueAt !== null ? dueAt : Infinity;
    const first = (windows: FreeWindow[]) =>
      windows.find(w => Math.max(w.start, cursor) + length <= Math.min(w.end, deadline));
    const preferred = times && !advance && (!urgent || options.prefer !== false) ? first(times.preferred) : undefined;
    const allowed = needsToday && advance ? input.windows : times?.allowed ?? input.windows;
    let window = preferred ?? first(allowed);
    if (!window && needsToday) window = first(input.windows);
    if (!window) return [];
    const priority = needsToday ? 0 : urgent ? 1 : preferred ? 2 : 3;
    return [{ step, start: Math.max(window.start, cursor), until: Math.min(window.end, deadline), priority }];
  }).sort((a, b) => a.priority - b.priority || a.start - b.start || a.until - b.until);
  if (options.select) return options.select(choices, index);
  const target = choices[0];
  if (!target || target.start === cursor) return target;
  const cutoff = choices[input.capacity.maxFocusBlocks - index - 1]?.priority ?? Infinity;
  return choices.find(c => c.priority <= cutoff && c.start + FOCUS_MS + rest * MINUTE <= target.start) ?? target;
}

function windowPacing(input: PlacementInput, window: FreeWindow, placed: number) {
  const previous = input.reserved?.filter(block => block.end <= window.start) ?? [];
  const count = previous.length;
  const rest = previous.some(block => block.end === window.start) ? breakAfter(count + placed, input.capacity) : 0;
  return { count, start: window.start + rest * MINUTE };
}

function scheduleFocus(input: PlacementInput, options: DeadlineOptions = {}): PlacedFocus[] {
  const { capacity, now, noon, steps, windows } = input;
  const ordered = orderForCondition(steps, capacity, now);
  const afternoon = capacity.heavyPlacement === "earlier"
    ? [...steps].sort(compareDeadlines)
    : ordered;
  const scheduled = new Set<PendingStep>();
  const spent = new Map<string, number>();
  const focus: PlacedFocus[] = [];

  for (const window of windows) {
    const prior = windowPacing(input, window, focus.length);
    let cursor = Math.max(prior.start, now);
    while (focus.length < capacity.maxFocusBlocks) {
      const candidates = cursor < noon ? ordered : afternoon;
      const fits = (candidate: PendingStep) =>
        !scheduled.has(candidate)
        && (candidate.earliestWindowStart === undefined || window.start >= candidate.earliestWindowStart)
        && (spent.get(candidate.taskId) ?? 0) < candidate.todayActions
        && cursor + FOCUS_MS <= window.end
        && (candidate.dueAt === null || candidate.dueAt <= now || cursor + FOCUS_MS <= candidate.dueAt);
      // 同じタスクの中は、時間帯や工程の負荷が違っても木の順番を守る。
      const first = new Map<string, PendingStep>();
      for (const step of steps) if (!first.has(step.taskId) && fits(step)) first.set(step.taskId, step);
      const ready = (candidate: PendingStep) => first.get(candidate.taskId) === candidate;
      const rest = breakAfter(prior.count + focus.length + 1, capacity);
      const choice = input.focusWindows ? nextFocus(input, candidates.filter(ready), cursor, rest, spent, focus.length, options)
        : { step: candidates.find(ready), start: cursor };
      if (!choice?.step || choice.start + FOCUS_MS > window.end) break;
      const { step, start } = choice;
      scheduled.add(step);
      const slot = placeFocus(step, start, window.end, rest);
      focus.push(slot);
      spent.set(step.taskId, (spent.get(step.taskId) ?? 0) + 1);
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

function inAvoidedTime(input: PlacementInput, slot: PlacedFocus) {
  const times = input.focusWindows?.[slot.step.load];
  return times !== undefined && !contains(times.allowed, slot);
}

function keepDeadlines(input: PlacementInput, initial: PlacedFocus[]) {
  const due = new Set(input.steps.filter(s => s.earliestWindowStart === undefined && isNearDeadline(s.dueAt, input.now)).map(s => s.taskId));
  const placed = (slots: PlacedFocus[]) => new Set(slots.filter(s => due.has(s.step.taskId)).map(s => s.step.taskId)).size;
  const overrides = (slots: PlacedFocus[]) => slots.filter(slot => inAvoidedTime(input, slot)).length;
  const limit = Math.min(due.size, input.capacity.maxFocusBlocks);
  if (placed(initial) >= limit && !overrides(initial)) return initial;
  let best = initial;
  const withoutPreference = scheduleFocus(input, { prefer: false });
  if (placed(withoutPreference) > placed(best)
    || (placed(withoutPreference) === placed(best) && overrides(withoutPreference) < overrides(best))) best = withoutPreference;
  if (placed(best) >= limit) return best;
  const target = placed(scheduleFocus({ ...input, focusWindows: undefined }));
  for (let advance = 1; advance <= input.capacity.maxFocusBlocks && placed(best) < target; advance++) {
    const earlier = scheduleFocus(input, { advance });
    if (placed(earlier) > placed(best)) best = earlier;
  }
  if (placed(best) >= target) return best;
  const alternativeOrders: PendingStep[][] = [[]];
  const maxOrders = input.capacity.maxFocusBlocks ** 2;
  for (const order of alternativeOrders) {
    const prefix: PendingStep[] = [];
    const select = (choices: FocusChoice[], index: number) => {
      const choice = order[index] ? choices.find(c => c.step === order[index]) : choices[0];
      if (!choice) return;
      if (!order[index]) {
        const triedLoads = new Set<string>();
        for (const { step } of choices) {
          if (alternativeOrders.length >= maxOrders) break;
          const key = due.has(step.taskId) ? "due" : step.load;
          if (triedLoads.has(key)) continue;
          triedLoads.add(key);
          if (step !== choice.step) alternativeOrders.push([...prefix.slice(0, index), step]);
        }
      }
      prefix[index] = choice.step;
      return choice;
    };
    const other = scheduleFocus(input, { advance: input.capacity.maxFocusBlocks, select });
    if (placed(other) > placed(best)) best = other;
    if (placed(best) >= target) return best;
  }
  return best;
}

function plannedFocus(input: PlacementInput) {
  const scheduled = scheduleFocus(input);
  const initial = input.focusWindows ? keepDeadlines(input, scheduled) : scheduled;
  if (input.capacity.heavyPlacement !== "later") return initial;
  const later = deferHeavyFocus(initial, input);
  if (!input.reserved?.length) return later;
  // 重い作業を約束の後ろに移すと長い休憩の順番も変わる。
  for (const [index, slot] of later.entries()) {
    const window = input.windows.find(w => w.start <= slot.start && slot.end <= w.end);
    if (!window) return initial;
    const prior = windowPacing(input, window, index);
    const previous = later[index - 1];
    const start = previous && previous.end >= window.start
      ? previous.end + breakAfter(prior.count + index, input.capacity) * MINUTE : prior.start;
    if (slot.start < start) return initial;
  }
  return later;
}

function placementReason(input: PlacementInput, focus: PlacedFocus[]): PlacementReasonKey | undefined {
  const { capacity, now, noon } = input;
  if (input.focusWindows) {
    if (focus.some(slot => inAvoidedTime(input, slot))) return "deadline_over_avoid";
    for (const slot of focus) {
      const times = input.focusWindows[slot.step.load];
      if (times && contains(times.preferred, slot)) {
        return slot.step.load === "heavy" ? "time_suits_heavy" : slot.step.load === "light" ? "time_suits_light" : "time_suits";
      }
    }
    const usual = plannedFocus({ ...input, focusWindows: undefined });
    if (usual.some(slot => inAvoidedTime(input, slot))) return "time_avoid";
  }
  if (capacity.heavyPlacement === "unchanged" || (capacity.level === "steady" && !capacity.shortSleep)) return undefined;
  const steady = scheduleFocus({ ...input, capacity: capacityFor("steady", input.score) });
  for (const [index, slot] of focus.entries()) {
    const usualIndex = steady.findIndex(({ step }) => step === slot.step);
    const usual = steady[usualIndex];
    if ((capacity.level === "low" || capacity.shortSleep) && isHeavyDeferred(slot.step, capacity, now) && usual) {
      if (index > usualIndex || startsLater(slot, focus, usual, steady)) return capacity.shortSleep ? "sleep_heavy_later" : "low_heavy_later";
    }
    if (capacity.level === "good" && !capacity.shortSleep && slot.start < noon && isHeavyPromoted(slot.step, capacity, now)) {
      const promoted = usual ? index < usualIndex || startsLater(usual, steady, slot, focus) : index < steady.length;
      if (promoted) return "good_heavy_morning";
    }
  }
  return undefined;
}

export function withFocusBreaks(focus: readonly Block[], windows: readonly FreeWindow[], capacity: PlacementCapacity): Block[] {
  const sorted = [...focus].sort((a, b) => a.start - b.start);
  const blocks: Block[] = [];
  for (const [index, block] of sorted.entries()) {
    blocks.push(block);
    const window = windows.find(w => w.start <= block.end && block.end < w.end);
    if (!window) continue;
    const end = Math.min(window.end, sorted[index + 1]?.start ?? Infinity, block.end + breakAfter(index + 1, capacity) * MINUTE);
    if (end > block.end) blocks.push({ kind: "break", start: block.end, end, title: "休憩" });
  }
  return blocks;
}

export function placeBlocks(input: PlacementInput): { blocks: Block[]; reasonKey?: PlacementReasonKey } {
  const windows = [...input.windows].sort((a, b) => a.start - b.start);
  const maxFocusBlocks = Math.max(0, input.capacity.maxFocusBlocks - (input.reserved?.length ?? 0));
  const sortedInput = { ...input, windows, capacity: { ...input.capacity, maxFocusBlocks } };
  const focus = plannedFocus(sortedInput);
  const reasonKey = placementReason(sortedInput, focus);
  const automatic = focus.map(({ step, start, end }): Block => ({
    kind: "focus", start, end, taskId: step.taskId, stepId: step.stepId, title: step.stepTitle || step.taskTitle,
  }));
  const blocks = withFocusBreaks([...(input.reserved ?? []), ...automatic], windows, input.capacity);
  return reasonKey ? { blocks, reasonKey } : { blocks };
}
