import type { PlacementLevel } from "./condition-placement.js";
import { planDateFor } from "./plan.js";
import type { TaskLoad } from "./task-estimates.js";
import { MINUTE, addDays, localMinuteOfDay, median } from "./time.js";

export const PLACEMENT_HISTORY_DAYS = 28;
const MIN_FOCUS_SESSIONS = 20;
const MIN_FOCUS_DAYS = 7;
const BOUNDARY_STEP = 30;
const EARLIEST_BOUNDARY = 600;
const LATEST_BOUNDARY = 900;
const DEFAULT_BOUNDARY = 720;
const MIN_HEAVY_PER_SIDE = 8;
const MIN_HEAVY_DAYS = 5;
const MIN_RATE_DIFFERENCE = 0.20;
const MIN_CAPACITY_DAYS = 7;
const DONE_PERCENTILE = 0.75;
const EXTRA_BLOCKS = 2;
const MIN_BLOCKS = 4;
const MAX_BLOCKS = 12;
const SECONDS_PER_MINUTE = 60;
const LOADS: readonly TaskLoad[] = ["light", "normal", "heavy"];

export interface PlacementSample {
  planDate: string;
  load: TaskLoad;
  firstPlacedAt: number;
  placedAt: number;
  outcome: "pending" | "done" | "missed" | "dropped";
  doneAt: number | null;
}

export interface FocusSample {
  startedAt: number;
  endedAt: number | null;
  plannedMinutes: number;
  pausedSeconds: number | null;
}

export interface DayLevel { day: string; level: PlacementLevel }

export interface PlacementHabitInput {
  date: string;
  timeZone: string;
  placements: readonly PlacementSample[];
  focusSessions: readonly FocusSample[];
  levels: readonly DayLevel[];
}

export interface PlacementHabit {
  heavyPlacement: "earlier" | "later" | "unchanged";
  boundaryMinute: number;
  maxFocusBlocks: number | null;
  basis: { days: number; heavyFirst: number; heavySecond: number; sessions: number };
}

export const DEFAULT_PLACEMENT_HABIT: PlacementHabit = {
  heavyPlacement: "unchanged",
  boundaryMinute: DEFAULT_BOUNDARY,
  maxFocusBlocks: null,
  basis: { days: 0, heavyFirst: 0, heavySecond: 0, sessions: 0 },
};

function validDateAndTimeZone(date: string, timeZone: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1970-01-01" || typeof timeZone !== "string") return false;
  const midnight = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

function validTime(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime());
}

function planMinuteOfDay(epoch: number, timeZone: string): number {
  const minute = localMinuteOfDay(epoch, timeZone);
  // 現地の時計を UTC 上に写し、夏時間の切り替え日も同じ時計時刻で日を区切る。
  const clock = new Date(minute * MINUTE).toISOString();
  return planDateFor(clock, "UTC") === clock.slice(0, 10) ? minute : minute + 1440;
}

function completedFocusMinutes({ startedAt, endedAt, plannedMinutes, pausedSeconds }: FocusSample): number | null {
  const pause = pausedSeconds ?? 0;
  if (!validTime(startedAt) || !validTime(endedAt) || endedAt < startedAt
    || !Number.isFinite(plannedMinutes) || plannedMinutes < 0 || !Number.isFinite(pause) || pause < 0) return null;
  const netMinutes = (endedAt - startedAt) / MINUTE - pause / SECONDS_PER_MINUTE;
  return Math.max(0, Math.min(plannedMinutes, netMinutes));
}

function focusBoundary({ timeZone, focusSessions }: PlacementHabitInput, historyDays: ReadonlySet<string>) {
  const startMinutes: number[] = [];
  const days = new Set<string>();
  for (const session of focusSessions) {
    if (completedFocusMinutes(session) === null) continue;
    const day = planDateFor(new Date(session.startedAt).toISOString(), timeZone);
    if (!historyDays.has(day)) continue;
    days.add(day);
    startMinutes.push(planMinuteOfDay(session.startedAt, timeZone));
  }
  const sessions = startMinutes.length;
  const middle = sessions >= MIN_FOCUS_SESSIONS && days.size >= MIN_FOCUS_DAYS ? median(startMinutes) : null;
  const boundaryMinute = middle === null ? DEFAULT_BOUNDARY
    : Math.max(EARLIEST_BOUNDARY, Math.min(LATEST_BOUNDARY, Math.round(middle / BOUNDARY_STEP) * BOUNDARY_STEP));
  return { boundaryMinute, sessions };
}

function countedPlacement({ load, outcome, firstPlacedAt, placedAt, doneAt }: PlacementSample): boolean {
  if (!LOADS.includes(load) || !validTime(firstPlacedAt) || !validTime(placedAt)) return false;
  if (outcome === "done") return validTime(doneAt);
  return outcome === "missed" && (doneAt === null || validTime(doneAt));
}

interface SideCount { done: number; total: number }

function heavyPreference(first: SideCount, second: SideCount, days: number): PlacementHabit["heavyPlacement"] {
  if (days < MIN_HEAVY_DAYS || first.total < MIN_HEAVY_PER_SIDE || second.total < MIN_HEAVY_PER_SIDE) return "unchanged";
  // 通分してから割り、率の引き算で差が 0.20 を下回る誤差を避ける。
  const difference = (first.done * second.total - second.done * first.total) / (first.total * second.total);
  if (Math.abs(difference) < MIN_RATE_DIFFERENCE) return "unchanged";
  return difference > 0 ? "earlier" : "later";
}

function focusBlockLimit(dailyDone: readonly number[]): number | null {
  if (dailyDone.length < MIN_CAPACITY_DAYS) return null;
  // 最近順位法。昇順で ceil(0.75 × 日数) 番目の完了数を取る。
  const rank = Math.ceil(DONE_PERCENTILE * dailyDone.length);
  const count = [...dailyDone].sort((a, b) => a - b)[rank - 1];
  return count === undefined ? null : Math.max(MIN_BLOCKS, Math.min(MAX_BLOCKS, count + EXTRA_BLOCKS));
}

export function placementHabit(input: PlacementHabitInput): PlacementHabit {
  if (!validDateAndTimeZone(input.date, input.timeZone)) return structuredClone(DEFAULT_PLACEMENT_HABIT);
  const historyDays = new Set(Array.from({ length: PLACEMENT_HISTORY_DAYS }, (_, i) => addDays(input.date, -1 - i)));
  const { boundaryMinute, sessions } = focusBoundary(input, historyDays);
  const byDay = new Map<string, PlacementSample[]>(Array.from(historyDays, day => [day, []]));
  for (const sample of input.placements) {
    if (countedPlacement(sample)) byDay.get(sample.planDate)?.push(sample);
  }

  const nonSteadyDays = new Set(input.levels.filter(row => row.level !== "steady").map(row => row.day));
  const first: SideCount = { done: 0, total: 0 };
  const second: SideCount = { done: 0, total: 0 };
  const dailyDone: number[] = [];
  let heavyDays = 0;
  for (const [day, placements] of byDay) {
    if (placements.length === 0) continue;
    const done = placements.filter(sample => sample.outcome === "done").length;
    dailyDone.push(done);
    if (done === 0 || nonSteadyDays.has(day)) continue;
    const heavy = placements.filter(sample => sample.load === "heavy");
    if (heavy.length > 0) heavyDays++;
    for (const sample of heavy) {
      const side = planMinuteOfDay(sample.firstPlacedAt, input.timeZone) < boundaryMinute ? first : second;
      side.total++;
      if (sample.outcome === "done") side.done++;
    }
  }
  return {
    heavyPlacement: heavyPreference(first, second, heavyDays),
    boundaryMinute,
    maxFocusBlocks: focusBlockLimit(dailyDone),
    basis: { days: dailyDone.length, heavyFirst: first.total, heavySecond: second.total, sessions },
  };
}
