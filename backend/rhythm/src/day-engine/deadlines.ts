import { model } from "../capacity/model.js";
import { withoutInterval } from "../day.js";
import type { FreeWindow } from "../focus-blocks.js";
import { MINUTE } from "../time.js";
import { HOUR, workFrom, type PlanningDays } from "./bands.js";
import { addWork, duration, emptyMinutes, remainingBudget, type Minutes } from "./budget.js";
import { reachableTask } from "./dependencies.js";
import { comparePlanIds } from "./order.js";
import type { EngineInput, EngineTask, Outlook, Placed } from "./types.js";

export interface Deadline {
  task: EngineTask;
  must: number;
  advance: number;
  target: number;
  pace: "near" | "flexible";
  share: number;
  summary: Omit<Outlook, "todayMinutes" | "remedies">;
}

export const cutoff = (task: EngineTask) => Math.min(task.dueAt ?? Infinity, task.workUntil ?? Infinity);
export const dueSoon = (task: EngineTask, now: number) => task.dueAt !== null && task.dueAt <= now + 24 * HOUR;

function available(windows: FreeWindow[], from: number, until: number) {
  let minutes = 0;
  for (const w of windows) minutes += Math.max(0, Math.min(w.end, until) - Math.max(w.start, from)) / MINUTE;
  return minutes;
}

function roomIn(limits: Minutes, free: number): Minutes {
  const total = Math.min(limits.total, free);
  return { total, cognitive: Math.min(total, limits.cognitive), physical: Math.min(total, limits.physical) };
}

function futureCapacity({ future }: PlanningDays, until: number, from = -Infinity) {
  let expected = emptyMinutes(), lower = emptyMinutes(), days = 0;
  for (const day of future) {
    if (day.start >= until) break;
    const free = available(day.free, from, until) * model.day.availablePercent / 100;
    const room = roomIn(day.limits, free);
    if (room.total > 0) days++;
    expected = sum(expected, room);
    lower = sum(lower, roomIn(day.conservative, free));
  }
  return { ...expected, lower, days };
}

export function scarceLoads(task: EngineTask, days: PlanningDays) {
  const later = futureCapacity(days, cutoff(task), task.notBefore);
  const work = emptyMinutes();
  for (const action of task.actions) {
    addWork(work, action, action.minutes * model.day.estimateFactor, days.today.capacity.source === "legacy");
  }
  return { cognitive: work.cognitive > later.cognitive, physical: work.physical > later.physical };
}

function sum(a: Minutes, b: Minutes): Minutes {
  return { total: a.total + b.total, cognitive: a.cognitive + b.cognitive, physical: a.physical + b.physical };
}

function deficit(work: Minutes, room: Minutes) {
  return Math.max(0, work.total - room.total, work.cognitive - room.cognitive, work.physical - room.physical);
}

function tight(work: Minutes, room: Minutes) {
  return work.total >= room.total * model.day.tightShare
    || (work.cognitive > 0 && work.cognitive >= room.cognitive * model.day.tightShare)
    || (work.physical > 0 && work.physical >= room.physical * model.day.tightShare);
}

function requiredPrefix(task: EngineTask, booked: Map<string, number>, cognitive: number, physical: number) {
  let minutes = 0;
  for (const action of task.actions) {
    if (cognitive <= 0 && physical <= 0) break;
    const left = action.minutes - (booked.get(action.id) ?? 0);
    const needed = Math.max(cognitive, physical);
    if (needed <= left && (cognitive <= 0 || action.demand.cognitive === 3)
      && (physical <= 0 || action.demand.physical === 3)) return minutes + needed;
    if (action.demand.cognitive === 3) cognitive -= left;
    if (action.demand.physical === 3) physical -= left;
    minutes += left;
  }
  return minutes;
}

function dueToday(due: Minutes, later: Minutes, prior: Minutes, prefix: number, task: EngineTask,
  booked: Map<string, number>, legacy: boolean): Minutes {
  const cognitive = Math.max(prior.cognitive, due.cognitive - later.cognitive);
  const physical = Math.max(prior.physical, due.physical - later.physical);
  const ordered = legacy ? 0 : requiredPrefix(task, booked, cognitive - prior.cognitive, physical - prior.physical);
  const total = Math.max(prior.total + Math.max(prefix, ordered), due.total - later.total, cognitive, physical);
  return { total, cognitive, physical };
}

export function deadlines(input: EngineInput, days: PlanningDays, fixed: Placed[],
  lastWindow?: (task: EngineTask) => number): Deadline[] {
  const { today } = days;
  const legacy = today.capacity.source === "legacy";
  const booked = new Map<string, number>();
  for (const b of fixed) booked.set(b.actionId, (booked.get(b.actionId) ?? 0) + duration(b));
  const free = fixed.reduce((windows, block) => withoutInterval(windows, block), today.free);
  const now = workFrom(input);
  const limits = remainingBudget(input, today.limits, fixed);
  const ordered = input.tasks.filter(t => t.actions.length)
    .sort((a, b) => cutoff(a) - cutoff(b) || (legacy ? comparePlanIds(a.id, b.id) : 0));
  const result: Deadline[] = [];
  let prior = emptyMinutes(), must = emptyMinutes(), early = emptyMinutes(), shortage = 0;
  for (const task of ordered) {
    const { dueAt, actions } = task;
    if (dueAt === null) continue;
    const until = cutoff(task);
    const later = futureCapacity(days, until);
    const room = roomIn(limits, available(free, now, until));
    const from = Math.max(task.notBefore ?? now, now);
    const afterStart = from > now ? futureCapacity(days, until, from) : later;
    const afterRoom = from > now ? roomIn(limits, available(free, from, until)) : room;
    const usableDays = afterStart.days + Number(afterRoom.total > 0);
    const work = emptyMinutes();
    const factor = model.day.estimateFactor;
    const reachable = reachableTask(task);
    let reachableMinutes = 0, reserved = 0;
    for (const action of reachable.actions) {
      const fixedMinutes = booked.get(action.id) ?? 0;
      reachableMinutes += action.minutes;
      reserved += fixedMinutes;
      addWork(work, action, action.minutes * factor - fixedMinutes, legacy);
    }
    const remainingMinutes = reachable === task ? reachableMinutes : actions.reduce((sum, a) => sum + a.minutes, 0);
    const blocked = remainingMinutes - reachableMinutes;
    const needed = reachableMinutes * factor;
    const due = sum(prior, work);
    const known = task.horizonComplete ?? input.horizonComplete;
    const prefix = known && dueAt > now && afterStart.days > 0 ? lastWindow?.(reachable) ?? 0 : 0;
    const cumulative = dueToday(due, later, must, prefix, reachable, booked, legacy);
    const preferred = legacy ? cumulative : dueToday(due, later.lower, early, prefix, reachable, booked, false);
    const advance = Math.ceil(preferred.total - early.total);
    const usable = sum(afterRoom, afterStart);
    const lateStart = from > now ? deficit(work, usable) : 0;
    const missing = deficit(cumulative, room);
    const required = Math.ceil(cumulative.total - must.total);
    const shortageMinutes = known ? blocked + Math.ceil(Math.max(0, missing - shortage, lateStart)) : 0;
    const pace = afterStart.days > 2 ? "flexible" : "near";
    const futureMinutes = !legacy && pace === "flexible" ? afterStart.lower.total : afterStart.total;
    const todayWeight = !legacy && usableDays > 2 ? today.paceFactor : 1;
    const futureWeight = afterStart.total > 0 ? futureMinutes / afterStart.total : 1;
    const pacedDays = Number(afterRoom.total > 0) * todayWeight + afterStart.days * futureWeight;
    const even = pacedDays ? needed / pacedDays : 0;
    const todayCapacity = Math.min(today.limits.total, available(today.free, from, until));
    const portion = pace === "flexible" ? Math.min(even * today.paceFactor, needed * todayCapacity / (todayCapacity + futureMinutes))
      : usableDays > 1 ? needed / 2 : reachableMinutes;
    const share = (todayCapacity > 0 ? portion : 0) - reserved;
    const target = Math.max(required, Math.ceil(even * todayWeight - reserved));
    const state = dueAt <= input.now ? "overdue" : !known ? "unknown" : shortageMinutes > 0 ? "short"
      : (from > now && tight(work, usable)) || tight(due, sum(room, later)) ? "tight" : "ok";
    result.push({
      task, must: required, advance, target, pace, share,
      summary: { taskId: task.id, dueAt, remainingMinutes, shortageMinutes, outlook: state,
        estimated: actions.some(a => a.minutesSource === "default") },
    });
    if (until > input.now) {
      prior = due;
      must = cumulative;
      early = preferred;
      shortage = Math.max(shortage, missing);
    }
  }
  return result;
}
