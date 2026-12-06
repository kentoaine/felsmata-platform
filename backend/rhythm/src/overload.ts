import { mergeIntervals, type Interval } from "./day.js";
import { remainingMinutes } from "./slots.js";
import { MINUTE } from "./time.js";
import type { DeadlineAllocation, TaskItem } from "./types.js";

const TIGHT_RATIO = 0.85;

export type LoadLevel = "ok" | "tight" | "overload" | "not_assessed";

export interface LoadCheckpoint {
  dueAt: string;
  taskIds: string[];
  requiredMinutes: number;
  availableMinutes: number;
  ratio: number | null;
}

export interface LoadAssessment {
  level: LoadLevel;
  ratio: number | null;
  critical: LoadCheckpoint | null;
  checkpoints: LoadCheckpoint[];
  shortageMinutes: number;
  shortTaskIds: string[];
  unassessedTaskIds: string[];
  overdueTaskIds: string[];
}

export function assessLoad({ now, knownThrough, tasks, capacity, held, allocations }: {
  now: number;
  knownThrough: number;
  tasks: TaskItem[];
  capacity: { start: number; end: number }[];
  held: { taskId: string; start: number; end: number }[];
  allocations: DeadlineAllocation[] | undefined;
}): LoadAssessment {
  const overdueTaskIds: string[] = [];
  const unassessedTaskIds: string[] = [];
  const byDeadline = new Map<number, { id: string; dueAt: string; minutes: number }[]>();
  for (const task of tasks) {
    if (!task.dueAt) continue;
    const due = Date.parse(task.dueAt);
    const minutes = Math.ceil(remainingMinutes(task));
    if (!Number.isFinite(due) || minutes <= 0) continue;
    if (due <= now) {
      overdueTaskIds.push(task.id);
    } else if (due > knownThrough || allocations === undefined) {
      unassessedTaskIds.push(task.id);
    } else {
      const group = byDeadline.get(due) ?? [];
      group.push({ id: task.id, dueAt: task.dueAt, minutes });
      byDeadline.set(due, group);
    }
  }

  const checkpoints: LoadCheckpoint[] = [];
  let critical: LoadCheckpoint | null = null;
  let peakRatio = 0;
  let requiredMinutes = 0;
  let available = mergeIntervals(capacity.map(({ start, end }): Interval => [start, end]));
  for (const [due, group] of [...byDeadline].sort(([a], [b]) => a - b)) {
    group.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const taskIds = group.map(task => task.id);
    const dueIds = new Set(taskIds);
    const reservations = held.filter(r => dueIds.has(r.taskId) && r.end > r.start)
      .map(({ start, end }): Interval => [start, end]);
    if (reservations.length) available = mergeIntervals([...available, ...reservations]);
    requiredMinutes += group.reduce((sum, task) => sum + task.minutes, 0);
    const availableMilliseconds = available.reduce((sum, [start, end]) => {
      const duration = Math.min(end, due) - Math.max(start, now);
      return sum + Math.max(0, duration);
    }, 0);
    const availableMinutes = availableMilliseconds / MINUTE;
    const ratio = requiredMinutes / availableMinutes;
    const checkpoint = {
      dueAt: group[0]!.dueAt, taskIds, requiredMinutes, availableMinutes,
      ratio: availableMinutes === 0 ? null : Math.round(requiredMinutes * 100 / availableMinutes) / 100,
    };
    checkpoints.push(checkpoint);
    if (ratio > peakRatio) {
      peakRatio = ratio;
      critical = checkpoint;
    }
  }

  const short = (allocations ?? []).filter(a => a.horizonComplete && Date.parse(a.dueAt) > now && a.unplacedMinutes > 0);
  const shortageMinutes = short.reduce((sum, a) => sum + a.unplacedMinutes, 0);
  let level: LoadLevel = "ok";
  if (shortageMinutes > 0) level = "overload";
  else if (peakRatio >= TIGHT_RATIO) level = "tight";
  else if (!critical && unassessedTaskIds.length) level = "not_assessed";
  return {
    level, ratio: critical?.ratio ?? null, critical, checkpoints, shortageMinutes,
    shortTaskIds: short.map(a => a.taskId).sort(),
    unassessedTaskIds: unassessedTaskIds.sort(),
    overdueTaskIds: overdueTaskIds.sort(),
  };
}
