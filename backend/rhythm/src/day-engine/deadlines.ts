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

function futureCapacity({ future }: PlanningDays, until: number) {
  let total = 0, heavy = 0, days = 0;
  for (const day of future) {
    const minutes = Math.min(day.limit, available(day.free, -Infinity, until) * 65 / 100);
    if (minutes > 0) days++;
    total += minutes;
    heavy += Math.min(minutes, day.heavyLimit);
  }
  return { total, heavy, days };
}

function outlook(needed: number, available: number, heavy: number, heavyAvailable: number): "tight" | "ok" {
  return needed >= available * 0.85 || (heavy > 0 && heavy >= heavyAvailable * 0.85) ? "tight" : "ok";
}

export function deadlines(input: EngineInput, days: PlanningDays, fixed: Placed[]): Deadline[] {
  const { today } = days;
  const booked = spent(fixed);
  const free = fixed.reduce((windows, block) => withoutInterval(windows, block), today.free);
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
    const room = Math.min(limit, available(free, workFrom(input), until));
    const heavyRoom = Math.min(room, heavyLimit);
    const usableDays = later.days + Number(room > 0);
    const remainingMinutes = actions.reduce((sum, a) => sum + a.minutes, 0);
    const heavyMinutes = actions.reduce((sum, a) => sum + (needOf(a) === 3 ? a.minutes : 0), 0);
    const reserved = spent(fixed.filter(block => block.taskId === task.id));
    const needed = remainingMinutes * 1.25;
    total += needed - reserved.total;
    heavy += heavyMinutes * 1.25 - reserved.heavy;

    mustHeavy = Math.max(mustHeavy, heavy - later.heavy);
    const cumulative = Math.max(must, total - later.total, mustHeavy);
    const deficit = Math.max(0, cumulative - room, mustHeavy - heavyRoom);
    const required = Math.ceil(cumulative - must);
    const shortageMinutes = input.horizonComplete ? Math.ceil(Math.max(0, deficit - shortage)) : 0;
    const target = usableDays ? Math.max(required, Math.ceil(needed / usableDays - reserved.total)) : required;
    const state = dueAt <= input.now ? "overdue" : !input.horizonComplete ? "unknown" : shortageMinutes > 0 ? "short"
      : outlook(total, room + later.total, heavy, heavyRoom + later.heavy);
    result.push({
      task, must: required, target,
      summary: { taskId: task.id, dueAt, remainingMinutes, shortageMinutes, outlook: state,
        estimated: actions.some(a => a.minutesSource === "default") },
    });
    must = cumulative;
    shortage = deficit;
  }
  return result;
}
