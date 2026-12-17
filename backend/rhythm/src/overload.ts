import { mergeIntervals, type Interval } from "./day.js";
import { remainingActions } from "./slots.js";
import { FOCUS_MS } from "./focus-time.js";
import type { DeadlineAllocation, TaskItem } from "./types.js";

const TIGHT_RATIO = 0.85;

export type LoadLevel = "ok" | "tight" | "overload" | "not_assessed";

export interface LoadCheckpoint {
  dueAt: string;
  taskIds: string[];
  requiredActions: number;
  availableActions: number;
  ratio: number | null;
}

export interface LoadAssessment {
  level: LoadLevel;
  ratio: number | null;
  critical: LoadCheckpoint | null;
  checkpoints: LoadCheckpoint[];
  shortageActions: number;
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
  const byDeadline = new Map<number, { id: string; dueAt: string; count: number }[]>();
  for (const task of tasks) {
    if (!task.dueAt) continue;
    const due = Date.parse(task.dueAt);
    const count = remainingActions(task);
    if (!Number.isFinite(due) || count <= 0) continue;
    if (due <= now) {
      overdueTaskIds.push(task.id);
    } else if (due > knownThrough || allocations === undefined) {
      unassessedTaskIds.push(task.id);
    } else {
      const group = byDeadline.get(due) ?? [];
      group.push({ id: task.id, dueAt: task.dueAt, count });
      byDeadline.set(due, group);
    }
  }

  const checkpoints: LoadCheckpoint[] = [];
  let critical: LoadCheckpoint | null = null;
  let peakRatio = 0;
  let requiredActions = 0;
  let available = mergeIntervals(capacity.map(({ start, end }): Interval => [start, end]));
  for (const [due, group] of [...byDeadline].sort(([a], [b]) => a - b)) {
    group.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const taskIds = group.map(task => task.id);
    const dueIds = new Set(taskIds);
    const reservations = held.filter(r => dueIds.has(r.taskId) && r.end > r.start)
      .map(({ start, end }): Interval => [start, end]);
    if (reservations.length) available = mergeIntervals([...available, ...reservations]);
    requiredActions += group.reduce((sum, task) => sum + task.count, 0);
    const availableActions = available.reduce((sum, [start, end]) => {
      const duration = Math.min(end, due) - Math.max(start, now);
      return sum + Math.max(0, Math.floor(duration / FOCUS_MS));
    }, 0);
    const ratio = requiredActions / availableActions;
    const checkpoint = {
      dueAt: group[0]!.dueAt, taskIds, requiredActions, availableActions,
      ratio: availableActions === 0 ? null : Math.round(requiredActions * 100 / availableActions) / 100,
    };
    checkpoints.push(checkpoint);
    if (ratio > peakRatio) {
      peakRatio = ratio;
      critical = checkpoint;
    }
  }

  const short = (allocations ?? []).filter(a => a.horizonComplete && Date.parse(a.dueAt) > now && a.unplacedActions > 0);
  const shortageActions = short.reduce((sum, a) => sum + a.unplacedActions, 0);
  let level: LoadLevel = "ok";
  if (shortageActions > 0) level = "overload";
  else if (peakRatio >= TIGHT_RATIO) level = "tight";
  else if (!critical && unassessedTaskIds.length) level = "not_assessed";
  return {
    level, ratio: critical?.ratio ?? null, critical, checkpoints, shortageActions,
    shortTaskIds: short.map(a => a.taskId).sort(),
    unassessedTaskIds: unassessedTaskIds.sort(),
    overdueTaskIds: overdueTaskIds.sort(),
  };
}
