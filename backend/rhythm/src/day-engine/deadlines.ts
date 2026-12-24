import { withoutInterval } from "../day.js";
import type { FreeWindow } from "../focus-blocks.js";
import { MINUTE } from "../time.js";
import { HOUR, workFrom, type PlanningDays } from "./bands.js";
import { needOf } from "./piece.js";
import type { EngineInput, EngineTask, Outlook, Placed } from "./types.js";

export interface Deadline {
  task: EngineTask;
  must: number;
  target: number;
  pace: "near" | "flexible";
  share: number;
  summary: Omit<Outlook, "todayMinutes" | "remedies">;
}

export const cutoff = (task: EngineTask) => Math.min(task.dueAt ?? Infinity, task.workUntil ?? Infinity);
export const dueSoon = (task: EngineTask, now: number) => task.dueAt !== null && task.dueAt <= now + 24 * HOUR;
export const duration = (slot: FreeWindow) => (slot.end - slot.start) / MINUTE;

export function spent(blocks: Placed[]) {
  let total = 0, heavy = 0;
  for (const block of blocks) {
    total += duration(block);
    if (block.need === 3) heavy += duration(block);
  }
  return { total, heavy };
}

function available(windows: FreeWindow[], from: number, until: number) {
  let minutes = 0;
  for (const w of windows) minutes += Math.max(0, Math.min(w.end, until) - Math.max(w.start, from)) / MINUTE;
  return minutes;
}

function futureCapacity({ future }: PlanningDays, until: number, from = -Infinity) {
  let total = 0, heavy = 0, days = 0;
  for (const day of future) {
    const minutes = Math.min(day.limit, available(day.free, from, until) * 65 / 100);
    if (minutes > 0) days++;
    total += minutes;
    heavy += Math.min(minutes, day.heavyLimit);
  }
  return { total, heavy, days };
}

function outlook(needed: number, available: number, heavy: number, heavyAvailable: number): "tight" | "ok" {
  return needed >= available * 0.85 || (heavy > 0 && heavy >= heavyAvailable * 0.85) ? "tight" : "ok";
}

export function deadlines(input: EngineInput, days: PlanningDays, fixed: Placed[],
  lastWindow?: (task: EngineTask) => number): Deadline[] {
  const { today } = days;
  const booked = spent(fixed);
  const free = fixed.reduce((windows, block) => withoutInterval(windows, block), today.free);
  const now = workFrom(input);
  const limit = Math.max(0, today.limit - input.doneMinutesToday - booked.total);
  const heavyLimit = Math.max(0, today.heavyLimit - input.doneHeavyMinutesToday - booked.heavy);
  const ordered = input.tasks.filter(t => t.actions.length)
    .sort((a, b) => cutoff(a) - cutoff(b) || a.id.localeCompare(b.id));
  const result: Deadline[] = [];
  let total = 0, heavy = 0, must = 0, mustHeavy = 0, shortage = 0;
  for (const task of ordered) {
    const { dueAt, actions } = task;
    if (dueAt === null) continue;
    const until = cutoff(task);
    const later = futureCapacity(days, until);
    const room = Math.min(limit, available(free, now, until));
    const heavyRoom = Math.min(room, heavyLimit);
    const from = Math.max(task.notBefore ?? now, now);
    const afterStart = from > now ? futureCapacity(days, until, from) : later;
    const afterRoom = from > now ? Math.min(limit, available(free, from, until)) : room;
    const usableDays = afterStart.days + Number(afterRoom > 0);
    const remainingMinutes = actions.reduce((sum, a) => sum + a.minutes, 0);
    const heavyMinutes = actions.reduce((sum, a) => sum + (needOf(a) === 3 ? a.minutes : 0), 0);
    const reserved = spent(fixed.filter(block => block.taskId === task.id));
    const needed = remainingMinutes * 1.25;
    const work = needed - reserved.total;
    const hard = heavyMinutes * 1.25 - reserved.heavy;
    const dueWork = total + work;
    const dueHeavy = heavy + hard;

    const known = task.horizonComplete ?? input.horizonComplete;
    const prefix = known && dueAt > now && afterStart.days > 0 ? lastWindow?.(task) ?? 0 : 0;
    const requiredHeavy = Math.max(mustHeavy, dueHeavy - later.heavy);
    const cumulative = Math.max(must + prefix, dueWork - later.total, requiredHeavy);
    const usable = afterRoom + afterStart.total;
    const usableHeavy = Math.min(afterRoom, heavyLimit) + afterStart.heavy;
    const lateStart = from > now ? Math.max(work - usable, hard - usableHeavy) : 0;
    const deficit = Math.max(0, cumulative - room, requiredHeavy - heavyRoom);
    const required = Math.ceil(cumulative - must);
    const shortageMinutes = known ? Math.ceil(Math.max(0, deficit - shortage, lateStart)) : 0;
    const pace = afterStart.days > 2 ? "flexible" : "near";
    const even = usableDays ? needed / usableDays : 0;
    const todayCapacity = Math.min(today.limit, available(today.free, from, until));
    const portion = pace === "flexible" ? Math.min(even * today.paceFactor, needed * todayCapacity / (todayCapacity + afterStart.total))
      : usableDays > 1 ? needed / 2 : remainingMinutes;
    const share = (todayCapacity > 0 ? portion : 0) - reserved.total;
    const target = Math.max(required, Math.ceil(even - reserved.total));
    const state = dueAt <= input.now ? "overdue" : !known ? "unknown" : shortageMinutes > 0 ? "short"
      : from > now && outlook(work, usable, hard, usableHeavy) === "tight" ? "tight"
      : outlook(dueWork, room + later.total, dueHeavy, heavyRoom + later.heavy);
    result.push({
      task, must: required, target, pace, share,
      summary: { taskId: task.id, dueAt, remainingMinutes, shortageMinutes, outlook: state,
        estimated: actions.some(a => a.minutesSource === "default") },
    });
    if (until > input.now) {
      total = dueWork;
      heavy = dueHeavy;
      must = cumulative;
      mustHeavy = requiredHeavy;
      shortage = deficit;
    }
  }
  return result;
}
