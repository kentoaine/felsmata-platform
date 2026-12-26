import { model } from "../capacity/model.js";
import { mergeIntervals } from "../day.js";
import type { FreeWindow } from "../focus-blocks.js";
import { addDays, MINUTE, planDayStart } from "../time.js";
import { limitsFor, type Minutes } from "./budget.js";
import type { Band, DayDecision, DayWindow, EngineInput } from "./types.js";

export const HOUR = 60 * MINUTE;

export interface Workday {
  start: number;
  free: FreeWindow[];
  bands: DayDecision["bands"];
  capacity: DayWindow["capacity"];
  short: boolean;
  paceFactor: number;
  windDown: number;
  limits: Minutes;
  conservative: Minutes;
}

function rhythm(at: number, day: DayWindow, short: boolean) {
  const factors = model.rhythm;
  const hours = (at - day.dayStart) / HOUR;
  if (hours < 0 || at >= day.windDown) return 0;
  if (at >= day.windDown - 90 * MINUTE) return factors.windDown;
  if (short && hours < 2) return factors.short;
  if (hours < 1) return factors.firstHour;
  if (hours < 5) return 1;
  if (hours < 8) return short ? factors.short : factors.afternoon;
  if (hours < 12) return factors.evening;
  return day.capacity.basis.includes("sleep_debt") ? factors.lateDebt : factors.late;
}

function level(cap: number, tired: boolean): Band {
  if (cap < 1) return 0;
  if (tired || cap < 1.8) return 1;
  return cap < 2.6 ? 2 : 3;
}

function workday(day: DayWindow, start: number, end: number, ease: EngineInput["ease"]): Workday {
  const { capacity, windDown, dayStart } = day;
  const short = capacity.basis.includes("sleep_short");
  const tired = ease.tiredAt ?? -Infinity;
  const paceFactor = capacity.source === "legacy" && capacity.missing.includes("sleep")
    ? capacity.time / model.legacy.unknown : capacity.time;
  const edges = [dayStart, ...[short ? 2 : 1, 5, 8, 12].map(h => dayStart + h * HOUR),
    windDown - 90 * MINUTE, windDown, tired, tired + 90 * MINUTE, end].sort((a, b) => a - b);
  const bands: Workday["bands"] = [];
  let cursor = start;
  for (const edge of edges) {
    if (edge <= cursor || edge > end) continue;
    const band = level(3 * paceFactor * rhythm(cursor, day, short), tired <= cursor && cursor < tired + 90 * MINUTE);
    const last = bands.at(-1);
    if (last?.band === band) last.end = edge;
    else bands.push({ start: cursor, end: edge, band });
    cursor = edge;
  }
  const free = mergeIntervals(day.free.map(w => [Math.max(start, dayStart, w.start), Math.min(end, windDown - model.day.windDownBuffer * MINUTE, w.end)]))
    .filter(([s, e]) => e - s >= 5 * MINUTE).map(([s, e]) => ({ start: s, end: e }));
  const usable = free.reduce((sum, w) => sum + (w.end - w.start) / MINUTE, 0);
  const budget = capacity.source === "legacy" ? day : { ...day, freeMinutes: Math.min(day.freeMinutes, usable) };
  return {
    start, capacity, short, windDown, bands, free, paceFactor,
    limits: limitsFor(budget), conservative: limitsFor(budget, capacity.uncertainty),
  };
}

export function planningDays(input: EngineInput) {
  const { days, date, timeZone, now } = input;
  const first = days[0];
  if (first?.date !== date) throw new RangeError("先頭に今日の計画日が必要です");
  const start = planDayStart(date, timeZone);
  let nextDate = addDays(date, 1);
  let end = planDayStart(nextDate, timeZone);
  const ease = { ...input.ease };
  if (ease.tiredAt !== undefined && ease.tiredAt > now) delete ease.tiredAt;
  const today = workday(first, start, end, ease);
  const future: Workday[] = [], hopeful: Workday[] = [];
  for (const day of days.slice(1)) {
    const begin = day.date === nextDate ? end : planDayStart(day.date, timeZone);
    nextDate = addDays(day.date, 1);
    end = planDayStart(nextDate, timeZone);
    const estimate = workday(day, begin, end, {});
    future.push(estimate);
    const capacity = day.capacity;
    hopeful.push(capacity.source === "legacy"
      ? workday({ ...day, capacity: { ...capacity, time: 1, cognitive: 1, physical: 1, basis: [], missing: [] } }, begin, end, {})
      : estimate);
  }
  return { today, future, hopeful };
}

export type PlanningDays = ReturnType<typeof planningDays>;

export function workFrom({ now, ease }: EngineInput): number {
  const tired = ease.tiredAt;
  return tired !== undefined && tired <= now ? Math.max(now, tired + 15 * MINUTE) : now;
}
