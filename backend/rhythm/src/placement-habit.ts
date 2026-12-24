import type { TaskLoad } from "./task-estimates.js";
import { MINUTE, PLAN_DAY_START_MINUTE, localMinuteOfDay, planDateFor, planDayStart } from "./time.js";

export const PLACEMENT_HISTORY_DAYS = 90;
export const TENDENCY_MINUTES = 120;
const HALF_WEIGHT_COUNT = 5;

export interface PlacementSample {
  taskId: string;
  actionId: string;
  at: number;
  load: TaskLoad;
  kind: "started" | "completed" | "not_now" | "lighter";
  reason?: "no_time" | "wrong_place" | "not_feeling";
  place?: string;
  activeSeconds?: number;
  undated?: boolean;
}

export interface PlacementHabitInput {
  now: number;
  timeZone: string;
  samples: readonly PlacementSample[];
}

export interface PlaceTendency {
  place: string;
  weight: number;
  done: number;
  total: number;
}

export interface PlacementHabit {
  times: { load: TaskLoad; startMinute: number; weight: number }[];
  places: PlaceTendency[];
  breakdownSuggestions: { taskId: string; actionId: string }[];
  doneMinutesToday: number;
  doneHeavyMinutesToday: number;
  undatedToday?: { minutes: number; completedWithoutTimer: boolean };
}

export const DEFAULT_PLACEMENT_HABIT: PlacementHabit = {
  times: [], places: [], breakdownSuggestions: [], doneMinutesToday: 0, doneHeavyMinutesToday: 0,
};

interface Count { done: number; total: number }

function add<T>(counts: Map<T, Count>, key: T, positive: boolean) {
  const count = counts.get(key) ?? { done: 0, total: 0 };
  count.total++;
  if (positive) count.done++;
  counts.set(key, count);
}

function weight({ done, total }: Count) {
  return (2 * done - total) / (total + HALF_WEIGHT_COUNT);
}

export function placementHabit({ now, timeZone, samples }: PlacementHabitInput): PlacementHabit {
  const start = planDayStart(planDateFor(new Date(now).toISOString(), timeZone), timeZone);
  const since = now - PLACEMENT_HISTORY_DAYS * 1440 * MINUTE;
  const valid = samples.filter(s => s.at > since && s.at <= now);
  const places = new Map<string, Count>();
  const times = new Map<TaskLoad, Map<number, Count>>();
  const reluctance = new Map<string, { taskId: string; count: number }>();
  const key = (s: PlacementSample) => s.actionId + "/" + String(s.at);
  const focused = new Set(valid.filter(s => s.activeSeconds !== undefined).map(key));
  const startedAt = new Map(valid.filter(s => s.kind === "started" && s.place).map(s => [key(s), s.place]));
  const timedToday = new Set(valid.filter(s => s.at >= start && s.activeSeconds !== undefined).map(s => s.actionId));
  let seconds = 0, heavySeconds = 0, undatedSeconds = 0;
  let completedWithoutTimer = false;
  for (const sample of valid) {
    const { taskId, actionId, at, load, kind, reason, activeSeconds = 0 } = sample;
    if (sample.undated && kind === "completed" && sample.activeSeconds === undefined) {
      if (at >= start && !timedToday.has(actionId)) completedWithoutTimer = true;
      continue;
    }
    if (kind === "started" && sample.activeSeconds === undefined && focused.has(key(sample))) continue;
    const place = sample.place ?? (sample.activeSeconds === undefined ? undefined : startedAt.get(key(sample)));
    if (at >= start) {
      seconds += activeSeconds;
      if (sample.undated) undatedSeconds += activeSeconds;
      if (load === "heavy") heavySeconds += activeSeconds;
    }
    const positive = kind === "started" || kind === "completed";
    if (!positive && reason === "not_feeling") {
      reluctance.set(actionId, { taskId, count: (reluctance.get(actionId)?.count ?? 0) + 1 });
    }
    if (place && reason !== "no_time") add(places, place, positive);
    if (reason === "wrong_place") continue;
    const clock = localMinuteOfDay(at, timeZone);
    const minute = clock < PLAN_DAY_START_MINUTE ? clock + 1440 : clock;
    const byTime = times.get(load) ?? new Map<number, Count>();
    add(byTime, minute - minute % TENDENCY_MINUTES, positive);
    times.set(load, byTime);
  }
  return {
    times: [...times].flatMap(([load, byTime]) => [...byTime].map(([startMinute, count]) =>
      ({ load, startMinute, weight: weight(count) }))).filter(t => t.weight)
      .sort((a, b) => a.startMinute - b.startMinute || a.load.localeCompare(b.load)),
    places: [...places].map(([place, count]) => ({ place, ...count, weight: weight(count) }))
      .filter(p => p.weight).sort((a, b) => a.place.localeCompare(b.place)),
    breakdownSuggestions: [...reluctance].filter(([, entry]) => entry.count >= 3)
      .map(([actionId, { taskId }]) => ({ actionId, taskId })).sort((a, b) => a.actionId.localeCompare(b.actionId)),
    doneMinutesToday: Math.floor(seconds / 60),
    doneHeavyMinutesToday: Math.floor(heavySeconds / 60),
    ...(undatedSeconds || completedWithoutTimer
      ? { undatedToday: { minutes: Math.floor(undatedSeconds / 60), completedWithoutTimer } } : {}),
  };
}
