import { addDays, atLocal, localIso, type FreeWindow, type PendingStep } from "@felsmata/rhythm";
import type { z } from "zod";
import type { memoryContext } from "./memory-context";

type TimeContext = Extract<z.infer<typeof memoryContext>, { contextKind: "time" }>["context"];
export interface TimePreference { context: TimeContext; created_at: string }
export type Load = PendingStep["load"];
export type Bands = Record<Load, Record<TimeContext["stance"], FreeWindow[]>>;
export const loads: Load[] = ["light", "normal", "heavy"];
const DAY = 1440;

function append(windows: FreeWindow[], start: number, end: number) {
  const last = windows.at(-1);
  if (last?.end === start) last.end = end;
  else windows.push({ start, end });
}

export function intersect(windows: FreeWindow[], bands: FreeWindow[]) {
  return windows.flatMap(w => bands.map(b => ({ start: Math.max(w.start, b.start), end: Math.min(w.end, b.end) })))
    .filter(w => w.start < w.end);
}

export function commonTimes(bands: Bands, stance: TimeContext["stance"], target: Load[] = loads) {
  return (target.length ? target : loads).map(load => bands[load][stance]).reduce(intersect);
}

export function localInterval(w: FreeWindow, timeZone: string) {
  return { start: localIso(w.start, timeZone), end: localIso(w.end, timeZone) };
}

export function toWindow({ start, end }: { start: string; end: string }): FreeWindow {
  return { start: Date.parse(start), end: Date.parse(end) };
}

export function timeBandsFor(date: string, timeZone: string, preferences: readonly TimePreference[] = []): Bands {
  const bands: Bands = {
    heavy: { avoid: [], suits: [] }, normal: { avoid: [], suits: [] }, light: { avoid: [], suits: [] },
  };
  if (!preferences.length) return bands;
  const startDays = [-1, 0, 1].map(offset => ({ offset, weekday: new Date(addDays(date, offset)).getUTCDay() + 1 }));
  const ranges = [...preferences].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .flatMap(({ context: { startMinute, endMinute, weekdays, stance, load } }) =>
      startDays.flatMap(({ offset, weekday }) => {
        if (weekdays && !weekdays.includes(weekday)) return [];
        const start = offset * DAY + startMinute;
        const end = offset * DAY + endMinute + (endMinute < startMinute ? DAY : 0);
        return end > 0 ? [{ start, end, stance, load }] : [];
      }));
  const cuts = [...new Set(ranges.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  for (const [index, start] of cuts.entries()) {
    const end = cuts[index + 1];
    if (end === undefined) break;
    for (const load of loads) {
      const latest = ranges.find(r => (r.load === load || r.load === "any") && r.start <= start && end <= r.end);
      if (latest) append(bands[load][latest.stance], start, end);
    }
  }
  for (const load of loads) {
    for (const w of [...bands[load].avoid, ...bands[load].suits]) {
      w.start = atLocal(date, w.start, timeZone);
      w.end = atLocal(date, w.end, timeZone);
    }
  }
  return bands;
}
