import { model } from "../capacity/model.js";
import { mergeIntervals } from "../day.js";
import { addDays, MINUTE, planDayStart } from "../time.js";
import { comparePlanIds } from "./order.js";
import { SHORT_ACTION } from "./piece.js";
import type { DayWindow, EngineInput, EngineTask, Placed } from "./types.js";

export function auditWindow(day: DayWindow, timeZone: string) {
  const start = planDayStart(day.date, timeZone);
  const end = Math.min(day.windDown - model.day.windDownBuffer * MINUTE, planDayStart(addDays(day.date, 1), timeZone));
  const calendar = mergeIntervals(day.free.map(w => [w.start, w.end]));
  const free = mergeIntervals(calendar.map(([a, b]) => [Math.max(start, day.dayStart, a), Math.min(end, b)]))
    .filter(([from, to]) => to - from >= 5 * MINUTE);
  const available = day.capacity.source === "legacy" ? calendar : free;
  const actual = available.reduce((ms, [from, to]) => ms + (to - from), 0) / MINUTE;
  const scaled = (base: number, factor: number) => Math.round(base * MINUTE * factor) / MINUTE;
  const limits = {
    total: Math.min(Math.min(actual, day.freeMinutes) * model.day.availablePercent / 100, scaled(model.day.focus, day.capacity.time)),
    cognitive: scaled(model.day.heavy, day.capacity.cognitive),
    physical: scaled(model.day.heavy, day.capacity.physical),
  };
  return { start, end, calendar, free, limits };
}

export const workDeadline = (task: EngineTask) => Math.min(task.dueAt ?? Infinity, task.workUntil ?? Infinity);

function fullFocusWindow(day: DayWindow, from: number, to: number) {
  const hour = 60 * MINUTE;
  const end = Math.min(to, day.windDown - 90 * MINUTE);
  const length = (start: number) => Math.min(end, start + 4 * hour) - Math.max(from, start);
  return Math.max(0, length(day.dayStart + hour), length(day.dayStart + 8 * hour)) / MINUTE;
}

// 旧入力の例外は24時間以内の締切で、将来の空きだけでは吸収できない分に限る。
export function legacyAllowances(input: EngineInput, dayIndex: number, now: number, progress: Map<string, number>, blocks: Placed[]) {
  const later = input.days.slice(dayIndex + 1).filter(d => d.dayStart < now + 1440 * MINUTE)
    .map(day => ({ day, ...auditWindow(day, input.timeZone) }));
  const agreed = dayIndex === 0 ? input.agreed : input.days[dayIndex]?.agreed ?? [];
  const booked = new Map<string, number>();
  for (const b of blocks) {
    if (b.agreed && agreed.some(a => a.actionId === b.actionId && a.start === b.start)) {
      booked.set(b.actionId, (booked.get(b.actionId) ?? 0) + (b.end - b.start) / MINUTE);
    }
  }
  const tasks = input.tasks.filter(t => t.dueAt !== null && workDeadline(t) > now)
    .sort((a, b) => workDeadline(a) - workDeadline(b) || comparePlanIds(a.id, b.id));
  const allowed = new Map<string, number>();
  let due = 0, heavyDue = 0, required = 0, heavyRequired = 0;
  for (const task of tasks) {
    const until = workDeadline(task);
    if (until > now + 1440 * MINUTE) break;
    let available = 0, heavyAvailable = 0, longest = 0, longestHeavy = 0;
    for (const { day, free, limits } of later) {
      let raw = 0;
      for (const [from, to] of free) {
        const length = Math.max(0, Math.min(to, until) - from) / MINUTE;
        raw += length;
        longest = Math.max(longest, length);
        longestHeavy = Math.max(longestHeavy, fullFocusWindow(day, from, Math.min(to, until)));
      }
      const room = Math.min(limits.total, raw * model.day.availablePercent / 100);
      available += room;
      heavyAvailable += Math.min(room, limits.cognitive, limits.physical);
    }
    let prefix = 0, lastChance = 0, lightBooked = 0;
    for (const action of task.actions) {
      const left = action.minutes - (progress.get(action.id) ?? 0);
      if (left <= 0) continue;
      prefix += left;
      due += left * model.day.estimateFactor;
      const heavy = action.demand.cognitive === 3 || action.demand.physical === 3;
      if (heavy) heavyDue += left * model.day.estimateFactor;
      else lightBooked += booked.get(action.id) ?? 0;
      const uninterrupted = heavy && left > SHORT_ACTION ? longestHeavy : longest;
      if (!action.splittable && left > uninterrupted) lastChance = prefix;
    }
    heavyRequired = Math.max(heavyRequired, heavyDue - heavyAvailable);
    const need = Math.max(required, due - available, heavyRequired);
    const quota = Math.ceil(need - required);
    const heavy = Math.ceil(heavyRequired - required);
    if (task.dueAt !== null && task.dueAt <= now + 1440 * MINUTE) {
      const prefixDue = (task.horizonComplete ?? input.horizonComplete) ? lastChance : 0;
      allowed.set(task.id, Math.max(prefixDue, quota, heavy + Math.min(quota, lightBooked)));
    }
    required = need;
  }
  return allowed;
}
