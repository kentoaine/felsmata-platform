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
/**
 * 場所ごとのやれた割合を使う下限。重い作業の前半・後半と同じく、1か所8件・4日以上と、比べる残りの場所にも8件を求める。
 * 1日だけの外出や数件の取りこぼしで、その場所を向く・向かないと決めないため。
 */
const MIN_PLACE_SAMPLES = 8;
const MIN_PLACE_DAYS = 4;
const MIN_CAPACITY_DAYS = 7;
const DONE_PERCENTILE = 0.75;
const EXTRA_BLOCKS = 2;
const MIN_BLOCKS = 4;
const MAX_BLOCKS = 12;
const LOADS: readonly TaskLoad[] = ["light", "normal", "heavy"];

export interface PlacementSample {
  planDate: string;
  load: TaskLoad;
  firstPlacedAt: number;
  placedAt: number;
  outcome: "pending" | "done" | "missed" | "dropped";
  doneAt: number | null;
  /** 置いた空きの場所を表す鍵。場所が分からなかった配置には付かない。 */
  place?: string;
}

export interface FocusSample {
  startedAt: number;
}

export interface DayLevel { day: string; level: PlacementLevel }

export interface PlacementHabitInput {
  date: string;
  timeZone: string;
  placements: readonly PlacementSample[];
  focusSessions: readonly FocusSample[];
  levels: readonly DayLevel[];
}

export interface PlaceTendency {
  place: string;
  stance: "suits" | "avoid";
  done: number;
  total: number;
}

export interface PlacementHabit {
  heavyPlacement: "earlier" | "later" | "unchanged";
  boundaryMinute: number;
  maxFocusBlocks: number | null;
  /** ほかの場所よりやれた割合が 0.20 以上高い・低い場所。 */
  places: PlaceTendency[];
  basis: { days: number; heavyFirst: number; heavySecond: number; sessions: number };
}

export const DEFAULT_PLACEMENT_HABIT: PlacementHabit = {
  heavyPlacement: "unchanged",
  boundaryMinute: DEFAULT_BOUNDARY,
  maxFocusBlocks: null,
  places: [],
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

function focusBoundary({ timeZone, focusSessions }: PlacementHabitInput, historyDays: ReadonlySet<string>) {
  const startMinutes: number[] = [];
  const days = new Set<string>();
  for (const session of focusSessions) {
    if (!validTime(session.startedAt)) continue;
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

function placeTendencies(samples: readonly PlacementSample[]): PlaceTendency[] {
  const byPlace = new Map<string, { done: number; total: number; days: Set<string> }>();
  for (const sample of samples) {
    if (sample.place === undefined) continue;
    const count = byPlace.get(sample.place) ?? { done: 0, total: 0, days: new Set<string>() };
    count.total++;
    if (sample.outcome === "done") count.done++;
    count.days.add(sample.planDate);
    byPlace.set(sample.place, count);
  }
  const located = [...byPlace.values()].reduce((sum, c) => ({ done: sum.done + c.done, total: sum.total + c.total }), { done: 0, total: 0 });
  return [...byPlace.entries()].flatMap(([place, { done, total, days }]) => {
    const rest = { done: located.done - done, total: located.total - total };
    if (total < MIN_PLACE_SAMPLES || days.size < MIN_PLACE_DAYS || rest.total < MIN_PLACE_SAMPLES) return [];
    const difference = (done * rest.total - rest.done * total) / (total * rest.total);
    if (Math.abs(difference) < MIN_RATE_DIFFERENCE) return [];
    return [{ place, stance: difference > 0 ? "suits" as const : "avoid" as const, done, total }];
  }).sort((a, b) => a.place.localeCompare(b.place, "en"));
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
  const located: PlacementSample[] = [];
  let heavyDays = 0;
  for (const [day, placements] of byDay) {
    if (placements.length === 0) continue;
    const done = placements.filter(sample => sample.outcome === "done").length;
    dailyDone.push(done);
    if (done === 0 || nonSteadyDays.has(day)) continue;
    located.push(...placements);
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
    places: placeTendencies(located),
    basis: { days: dailyDone.length, heavyFirst: first.total, heavySecond: second.total, sessions },
  };
}
