import { mergeIntervals, type Interval } from "./day.js";
import { MINUTE } from "./time.js";
import type { RhythmInput, TaskItem } from "./types.js";

/** Omit waiting tasks, missing prerequisites, and cyclic chains from automatic work. */
export function readyTaskGraph(input: RhythmInput): RhythmInput {
  if (!input.tasks.some(t => t.waitingOnOthers || t.prerequisiteTaskIds?.length)) return input;
  const usable = new Set<string>();
  const waiting = new Set(input.tasks.filter(t => !t.waitingOnOthers));
  const ordered: TaskItem[] = [];
  while (waiting.size) {
    const task = [...waiting].find(t => t.prerequisiteTaskIds?.every(id => usable.has(id)) ?? true);
    if (!task) break;
    usable.add(task.id);
    ordered.push(task);
    waiting.delete(task);
  }
  return { ...input, tasks: ordered };
}

/** Apply a successor's deadline as an internal scheduling limit to its prerequisites. */
export function deadlineOrder(tasks: TaskItem[], includeUndated = false, preference?: (previous: TaskItem | undefined, task: TaskItem) => number) {
  const priority = (a: TaskItem, b: TaskItem) => (a.priority ?? 2) - (b.priority ?? 2) || a.id.localeCompare(b.id);
  const due = new Map(tasks.flatMap(t => t.dueAt && Number.isFinite(Date.parse(t.dueAt))
    ? [[t.id, Date.parse(t.dueAt)] as const] : []));
  for (const t of [...tasks].reverse()) {
    const until = due.get(t.id);
    if (until === undefined) continue;
    for (const id of t.prerequisiteTaskIds ?? []) due.set(id, Math.min(until, due.get(id) ?? Infinity));
  }
  const pending = tasks.filter(t => due.has(t.id) || includeUndated)
    .sort((a, b) => (due.get(a.id) ?? Infinity) - (due.get(b.id) ?? Infinity) || priority(a, b));
  const result: { task: TaskItem; due: number }[] = [];
  const ordered = new Set<string>();
  while (pending.length) {
    const ready = (task: TaskItem) => task.prerequisiteTaskIds?.every(id => ordered.has(id)) ?? true;
    let i = pending.findIndex(ready);
    const first = pending[i];
    if (first && preference) {
      const previous = result.at(-1)?.task;
      let cost = preference(previous, first);
      for (let j = i + 1; j < pending.length; j++) {
        const next = pending[j];
        if (!next || due.get(next.id) !== due.get(first.id) || (next.priority ?? 2) !== (first.priority ?? 2)) break;
        if (ready(next) && preference(previous, next) < cost) { i = j; cost = preference(previous, next); }
      }
    }
    if (i === -1) break;
    const task = pending.splice(i, 1)[0];
    if (!task) break;
    result.push({ task, due: due.get(task.id) ?? Infinity });
    ordered.add(task.id);
  }
  return result;
}

export interface ScheduledWork { taskId: string; start: number; end: number }

export function allocatedRequiredWork(task: TaskItem, intervals: Interval[]): boolean {
  if (task.remainingMinutes === 0) return true;
  const minutes = mergeIntervals(intervals).map(([start, end]) => (end - start) / MINUTE);
  if (task.splittable === false) return minutes.some(n => n >= task.remainingMinutes);
  const minimum = Math.min(task.minBlockMinutes ?? 1, task.remainingMinutes);
  return minutes.reduce((sum, n) => n >= minimum ? sum + n : sum, 0) >= task.remainingMinutes;
}

export function prerequisitesPlaced(
  task: TaskItem, at: number, work: ScheduledWork[], required: ReadonlyMap<string, TaskItem>,
): boolean {
  return task.prerequisiteTaskIds?.every(id => {
    const before = required.get(id);
    return before !== undefined && allocatedRequiredWork(before,
      work.filter(w => w.taskId === id && w.end <= at).map((w): Interval => [w.start, w.end]));
  }) ?? true;
}
