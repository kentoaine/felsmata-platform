import { STEP_MINUTES } from "./condition-placement.js";
import type { ConditionSignals } from "./condition.js";
import type { Interval } from "./day.js";
import { isHeavyLoad } from "./task-estimates.js";
import { MINUTE, ceilTo, floorTo, parse } from "./time.js";

const DEFER_AT_FACTOR = 0.8;

export interface ProtectionPolicy {
  leisureMinutes: number;
  bufferRatio: number;
  signals?: ConditionSignals;
}

export interface ProtectedDay {
  work: Interval[];
  leisure: Interval[];
  margin: Interval[];
  workMinutes: number;
}

function appendEarlier(intervals: Interval[], start: number, end: number): void {
  if (start >= end) return;
  const later = intervals.at(-1);
  if (later && end === later[0]) later[0] = start;
  else intervals.push([start, end]);
}

export function protectFree(free: Interval[], policy: ProtectionPolicy, factor: number, from: number): ProtectedDay {
  const open = ceilTo(from, 5);
  const total = free.reduce((sum, [start, end]) => {
    const minutes = (end - Math.max(start, open)) / MINUTE;
    return minutes >= STEP_MINUTES ? sum + minutes : sum;
  }, 0);
  let leisureLeft = Math.min(policy.leisureMinutes, total);
  const afterLeisure = total - leisureLeft;
  const factorPercent = Math.round(factor * 100);
  const bufferPercent = Math.round(policy.bufferRatio * 100);
  const usable = Math.floor(afterLeisure * factorPercent * (100 - bufferPercent) / 10_000);
  let marginLeft = afterLeisure - usable;
  const work: Interval[] = [];
  const leisure: Interval[] = [];
  const margin: Interval[] = [];
  let workMinutes = 0;

  for (let i = free.length - 1; i >= 0; i--) {
    const [start, end] = free[i]!;
    const availableStart = Math.max(start, open);
    if (end - availableStart < STEP_MINUTES * MINUTE) {
      work.push([start, end]);
      continue;
    }

    const leisureStart = Math.max(availableStart, end - leisureLeft * MINUTE);
    leisureLeft -= (end - leisureStart) / MINUTE;
    const marginStart = Math.max(availableStart, leisureStart - marginLeft * MINUTE);
    marginLeft -= (leisureStart - marginStart) / MINUTE;

    const alignedEnd = floorTo(marginStart, 5);
    const workEnd = alignedEnd - availableStart >= STEP_MINUTES * MINUTE ? alignedEnd : availableStart;
    if (start < workEnd) work.push([start, workEnd]);
    workMinutes += (workEnd - availableStart) / MINUTE;
    appendEarlier(margin, workEnd, leisureStart);
    appendEarlier(leisure, leisureStart, end);
  }

  return { work: work.reverse(), leisure: leisure.reverse(), margin: margin.reverse(), workMinutes };
}

type AllocationShortage = { taskId?: string; unplacedActions: number };

export function increasesShortage(previous: AllocationShortage[], next: AllocationShortage[]): boolean {
  const byTask = new Map(previous.map((entry, index) => [entry.taskId ?? index, entry.unplacedActions]));
  return next.some((entry, index) => entry.unplacedActions > (byTask.get(entry.taskId ?? index) ?? 0));
}

export function deferHeavyToday<
  Task extends { id: string; dueAt?: string; load?: number },
  Forecast extends { allocations: AllocationShortage[] },
>(tasks: Task[], factor: number, run: (todayTasks: Task[]) => Forecast | undefined,
  mayDefer: (task: Task, next: Forecast | undefined, previous: Forecast | undefined) => boolean = () => true) {
  let todayTasks = tasks;
  let forecast = run(todayTasks);
  const deferred: string[] = [];
  if (factor > DEFER_AT_FACTOR) return { tasks: todayTasks, forecast, deferred };

  const heavy = tasks.filter(task => isHeavyLoad(task.load)).sort((a, b) => {
    const aDue = a.dueAt ? parse(a.dueAt) : Infinity;
    const bDue = b.dueAt ? parse(b.dueAt) : Infinity;
    if (aDue !== bDue) return aDue - bDue;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  for (const task of heavy) {
    const remaining = todayTasks.filter(item => item.id !== task.id);
    const next = forecast && run(remaining);
    if (!mayDefer(task, next, forecast)) continue;
    if (forecast && next && increasesShortage(forecast.allocations, next.allocations)) continue;
    todayTasks = remaining;
    forecast = next;
    deferred.push(task.id);
  }
  return { tasks: todayTasks, forecast, deferred };
}
