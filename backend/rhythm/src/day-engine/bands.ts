import { mergeIntervals } from "../day.js";
import type { FreeWindow } from "../focus-blocks.js";
import { addDays, MINUTE, planDayStart } from "../time.js";
import type { Band, DayDecision, DayWindow, EngineInput, Rest } from "./types.js";

const baseByRest = { usual: 1, short: 0.8, very_short: 0.63, unknown: 0.75 };
export const HOUR = 60 * MINUTE;

export interface Workday {
  free: FreeWindow[];
  bands: DayDecision["bands"];
  rest: Rest;
  short: boolean;
  paceFactor: number;
  windDown: number;
  limit: number;
  heavyLimit: number;
}

function rhythm(at: number, day: DayWindow, short: boolean) {
  const hours = (at - day.dayStart) / HOUR;
  if (hours < 0 || at >= day.windDown) return 0;
  if (at >= day.windDown - 90 * MINUTE) return 0.5;
  if (short && hours < 2) return 0.6;
  if (hours < 1) return 0.7;
  if (hours < 5) return 1;
  if (hours < 8) return short ? 0.6 : 0.75;
  return hours < 12 ? 0.9 : 0.7;
}

function level(cap: number, tired: boolean): Band {
  if (cap < 1) return 0;
  if (tired || cap < 1.8) return 1;
  return cap < 2.6 ? 2 : 3;
}

function workday(day: DayWindow, start: number, end: number, ease: EngineInput["ease"]): Workday {
  const { rest, windDown, dayStart } = day;
  const short = rest === "short" || rest === "very_short";
  const tired = ease.tiredAt ?? -Infinity;
  const adjusted = baseByRest[rest] - (ease.recoveryLow ? 0.1 : 0);
  const base = Math.max(0.45, adjusted * (ease.easeToday || tired >= start ? 0.8 : 1));
  const scaledMinutes = (minutes: number) => Math.round(minutes * MINUTE * base) / MINUTE;
  const edges = [dayStart, ...[short ? 2 : 1, 5, 8, 12].map(h => dayStart + h * HOUR),
    windDown - 90 * MINUTE, windDown, tired, tired + 90 * MINUTE, end].sort((a, b) => a - b);
  const bands: Workday["bands"] = [];
  let cursor = start;
  for (const edge of edges) {
    if (edge <= cursor || edge > end) continue;
    const band = level(3 * base * rhythm(cursor, day, short), tired <= cursor && cursor < tired + 90 * MINUTE);
    const last = bands.at(-1);
    if (last?.band === band) last.end = edge;
    else bands.push({ start: cursor, end: edge, band });
    cursor = edge;
  }
  const free = mergeIntervals(day.free.map(w => [Math.max(start, dayStart, w.start), Math.min(end, windDown - 30 * MINUTE, w.end)]))
    .filter(([s, e]) => e - s >= 5 * MINUTE).map(([s, e]) => ({ start: s, end: e }));
  return {
    rest, short, windDown, bands, free,
    paceFactor: rest === "unknown" ? base / baseByRest.unknown : base,
    limit: Math.min(day.freeMinutes * 65 / 100, scaledMinutes(300)), heavyLimit: scaledMinutes(180),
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
  // 実際の仮配置は控えめにし、分割が不可欠かどうかだけは、ふだんの夜を過ごせた場合でも確かめる。
  const future: Workday[] = [], hopeful: Workday[] = [];
  for (const day of days.slice(1)) {
    const begin = day.date === nextDate ? end : planDayStart(day.date, timeZone);
    nextDate = addDays(day.date, 1);
    end = planDayStart(nextDate, timeZone);
    const estimate = workday({ ...day, rest: "unknown" }, begin, end, {});
    future.push(estimate);
    hopeful.push(workday({ ...day, rest: "usual" }, begin, end, {}));
  }
  return { today, future, hopeful };
}

export type PlanningDays = ReturnType<typeof planningDays>;

export function workFrom({ now, ease }: EngineInput): number {
  const tired = ease.tiredAt;
  return tired !== undefined && tired <= now ? Math.max(now, tired + 15 * MINUTE) : now;
}
