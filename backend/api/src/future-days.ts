import {
  addDays, atLocal, dayAvailability, DEFAULT_PROFILE, localIso, localMinuteOfDay, planDateFor, planDayStart,
  type CalendarEvent, type DayWindow, type Rest, type RhythmInput,
} from "@felsmata/rhythm";
import type { DayPlanInput, PlacedEvent } from "./day-plan";
import { placeSampleKey, type PlaceSpan } from "./place-preferences";

const MINUTE = 60_000;
const FUTURE_MAX_DAYS = 6 * 7;
export type PlanWindow = DayWindow & { bedtime: number; debt: number };

function restLevel(input: DayPlanInput): Rest {
  if (input.rest) return input.rest;
  const sleep = input.axes?.sleep;
  return sleep === "low" ? "short" : sleep ? "usual" : "unknown";
}

function guardTimes(events: PlacedEvent[], places: PlaceSpan[]) {
  const ordered = events.filter(e => !e.noTaskOnly).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const holds = events.filter(event => event.noTaskOnly);
  for (const [i, event] of ordered.entries()) {
    const start = Date.parse(event.start), end = Date.parse(event.end);
    const before = places.find(w => w.start < start && start <= w.end) ?? ordered[i - 1]?.place;
    const after = places.find(w => w.start <= end && end < w.end) ?? ordered[i + 1]?.place;
    const changed = (place: typeof before) => event.place && place && placeSampleKey(place) !== placeSampleKey(event.place);
    holds.push({
      title: "", start: new Date(start - (changed(before) ? 15 : 5) * MINUTE).toISOString(),
      end: new Date(end + (changed(after) ? 15 : 10) * MINUTE).toISOString(),
    });
  }
  return holds;
}

export function planningWindow(input: DayPlanInput, date: string, busy: PlacedEvent[], places: PlaceSpan[]): PlanWindow {
  const { timeZone } = input;
  const today = date === planDateFor(input.now, timeZone);
  const toldStart = today && input.dayStart && planDateFor(input.dayStart, timeZone) === date
    ? Math.round(Date.parse(input.dayStart) / (30 * MINUTE)) * 30 * MINUTE : undefined;
  const dayStart = toldStart ?? atLocal(date, input.profile.wake_minutes, timeZone);
  const profile = {
    ...DEFAULT_PROFILE, defaultWakeMinute: input.profile.wake_minutes,
    preferredBedtimeMinute: input.profile.bedtime_minutes % 1440, prepMinutes: input.prepMinutes ?? DEFAULT_PROFILE.prepMinutes,
  };
  const events: CalendarEvent[] = busy.filter(e => !e.noTaskOnly).map(({ start, end, title }, index) =>
    ({ id: String(index), title, start, end, category: "unknown", fixed: true }));
  const rhythm: RhythmInput = {
    date, timeZone, profile, now: today ? input.now : localIso(planDayStart(date, timeZone), timeZone),
    events, noTaskIntervals: guardTimes(busy, places), reserveMorningPrep: input.prepMinutes !== undefined,
    sleep: today ? input.sleep.map(night => ({ ...night, source: "wearable" as const })) : [],
    wakeOverrides: toldStart === undefined ? undefined : [{ date, wakeMinute: localMinuteOfDay(toldStart, timeZone) }],
    offerRest: today && input.offerRest, meals: {}, mealClockMinutes: input.meals, tasks: [],
  };
  return { ...dayAvailability(rhythm, dayStart), rest: today ? restLevel(input) : "unknown" };
}

export function futureAvailabilityFor(input: DayPlanInput, date: string): PlanWindow[] {
  const { future, timeZone } = input;
  if (!future) return [];
  const furthest = addDays(date, FUTURE_MAX_DAYS);
  const days: PlanWindow[] = [];
  const events = future.busy.map(event => ({ event, start: Date.parse(event.start), end: Date.parse(event.end) }));
  for (let day = addDays(date, 1); day <= future.through && day <= furthest; day = addDays(day, 1)) {
    const from = atLocal(addDays(day, -1), 0, timeZone), to = atLocal(addDays(day, 2), 0, timeZone);
    const busy = events.filter(event => event.start < to && event.end > from).map(({ event }) => event);
    days.push(planningWindow(input, day, busy, []));
  }
  return days;
}
