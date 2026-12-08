import { mergeIntervals, type Interval } from "./day.js";
import { MINUTE } from "./time.js";
import type { ScheduledWork } from "./task-dependencies.js";
import { isHeavyLoad } from "./task-estimates.js";
import type { RhythmInput, TaskItem } from "./types.js";

interface PlacementWindow { start: number; end: number }

export function hasPreferences(input: RhythmInput): boolean {
  return !!input.previousWork?.length || input.tasks.some(task => task.projectId || isHeavyLoad(task.load));
}

export function schedulesUndatedWork(input: RhythmInput): boolean {
  return input.tasks.some(task => task.waitingOnOthers || task.prerequisiteTaskIds?.length || task.splittable === false
    || task.location || task.equipment?.length || task.projectId || isHeavyLoad(task.load));
}

export function usesPlacement(input: RhythmInput): boolean {
  return schedulesUndatedWork(input) || !!input.previousWork?.some(work => input.tasks.some(task => task.id === work.taskId && task.dueAt));
}

export function resourceWindows<T extends PlacementWindow>(input: RhythmInput, task: TaskItem, windows: T[]): T[] {
  if (!task.location && !task.equipment?.length) return windows;
  const coverage = mergeIntervals((input.resources ?? []).filter(resource =>
    (!task.location || resource.location === task.location)
    && (task.equipment ?? []).every(item => resource.equipment?.includes(item)))
    .map((resource): Interval => [Date.parse(resource.start), Date.parse(resource.end)])
    .filter(([start, end]) => start < end));
  return windows.flatMap(window => coverage.map(([start, end]) => ({
    ...window, start: Math.max(window.start, start), end: Math.min(window.end, end),
  }))).filter(window => window.start < window.end);
}

export function resourcesCover(input: RhythmInput, task: TaskItem, interval: PlacementWindow): boolean {
  return resourceWindows(input, task, [interval]).some(r => r.start === interval.start && r.end === interval.end);
}

export function readyAt(task: TaskItem, completions: Map<string, number>): number {
  return (task.prerequisiteTaskIds ?? []).reduce((latest, id) => Math.max(latest, completions.get(id) ?? Infinity), -Infinity);
}

export function transition(previous: TaskItem | undefined, task: TaskItem): number {
  if (!previous) return 0;
  if (isHeavyLoad(previous.load) && isHeavyLoad(task.load)) return 2;
  return previous.projectId && task.projectId !== previous.projectId ? 1 : 0;
}

export function preferredWindows<T extends PlacementWindow>(input: RhythmInput, task: TaskItem, windows: T[],
  work: number, assigned: ScheduledWork[]): T[] {
  const previous = (input.previousWork ?? []).map(entry => ({ taskId: entry.taskId, start: Date.parse(entry.start), end: Date.parse(entry.end) }))
    .filter(entry => entry.start < entry.end);
  const heavy = new Set(input.tasks.filter(item => isHeavyLoad(item.load)).map(item => item.id));
  const heavyEnds = new Set(assigned.filter(item => heavy.has(item.taskId)).map(item => item.end));
  const heavyStarts = new Set(assigned.filter(item => heavy.has(item.taskId)).map(item => item.start));
  const heavyTask = heavy.has(task.id);
  const rest = 20 * MINUTE;
  const pieces = windows.flatMap(window => {
    const cuts = [window.start, window.end];
    const nearStart = heavyTask && heavyEnds.has(window.start);
    const nearEnd = heavyTask && heavyStarts.has(window.end);
    if (nearStart && window.start + rest < window.end) cuts.push(window.start + rest);
    if (nearEnd && window.end - rest > window.start) cuts.push(window.end - rest);
    for (const old of previous) {
      if (old.start > window.start && old.start < window.end) cuts.push(old.start);
      if (old.end > window.start && old.end < window.end) cuts.push(old.end);
    }
    const sorted = [...new Set(cuts)].sort((a, b) => a - b);
    if (task.splittable === false) {
      const starts = sorted.filter(start => start + work * MINUTE <= window.end);
      return starts.map(start => ({ ...window, start, end: start + work * MINUTE }));
    }
    return sorted.slice(1).map((end, index) => ({ ...window, start: sorted[index] ?? window.start, end }));
  });
  const score = (window: T) => {
    if (previous.some(old => old.taskId === task.id && old.start <= window.start && window.end <= old.end)) return -2;
    if (previous.some(old => old.taskId !== task.id && old.start < window.end && old.end > window.start)) return 2;
    return Number(heavyTask && (heavyEnds.has(window.start) || heavyStarts.has(window.end)));
  };
  return pieces.sort((a, b) => score(a) - score(b) || a.start - b.start);
}
