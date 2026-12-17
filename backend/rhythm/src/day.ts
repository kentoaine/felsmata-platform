import { MINUTE, addDays, atLocal, ceilTo, floorTo, localDate, parse } from "./time.js";
import { firstFixedEvent } from "./sleep.js";
import type { CalendarEvent, RhythmInput } from "./types.js";

export type Interval = [start: number, end: number];

export type DatedInterval = { date: string; start: number; end: number };

/** 消費・予約・除外した区間の前後を残す。日付などの属性を引き継ぐ。 */
export function withoutInterval<T extends { start: number; end: number }>(
  intervals: readonly T[], { start, end }: { start: number; end: number },
): T[] {
  return intervals.flatMap(interval => {
    if (end <= interval.start || interval.end <= start) return [interval];
    const pieces: T[] = [];
    if (interval.start < start) pieces.push({ ...interval, end: start });
    if (interval.end > end) pieces.push({ ...interval, start: end });
    return pieces;
  });
}

export function datedIntervals(start: number, end: number, zone: string): DatedInterval[] {
  const result: DatedInterval[] = [];
  while (start < end) {
    const date = localDate(start, zone);
    let next = end;
    if (localDate(end - 1, zone) !== date) {
      // Some zones advance at midnight or skip an entire date. Find the change on the
      // instant timeline: constructing a nonexistent local 00:00 can move backwards.
      let same = start, changed = end - 1;
      while (changed - same > 1) {
        const mid = same + Math.floor((changed - same) / 2);
        if (localDate(mid, zone) === date) same = mid;
        else changed = mid;
      }
      next = changed;
    }
    result.push({ date, start, end: next });
    start = next;
  }
  return result;
}

export function morningPrep(input: RhythmInput, wakeToday: number): Interval | null {
  if (!input.reserveMorningPrep || input.profile.prepMinutes === 0) return null;
  const first = firstFixedEvent(input);
  if (!first) return null;
  const end = parse(first.start);
  const start = Math.max(wakeToday, end - input.profile.prepMinutes * MINUTE);
  return start < end ? [start, end] : null;
}

export function intervalsBetween(intervals: { start: string; end: string }[], from: number, to: number): Interval[] {
  return intervals
    .map(({ start, end }): Interval => [Math.max(from, parse(start)), Math.min(to, parse(end))])
    .filter(([start, end]) => end > start);
}

/** 時間拘束する終日予定は塞ぐ。終日の締切メモ（fixed:false）と「空き」は塞がない。 */
export function busyBetween(events: CalendarEvent[], from: number, to: number): Interval[] {
  return intervalsBetween(events.filter((e) => e.category !== "free" && (!e.allDay || e.fixed)), from, to);
}

/** 日付をまたぐ予定も当日と重なる部分を塞ぐ。終日予定の end は排他的。 */
export function busyIntervals(events: CalendarEvent[], date: string, timeZone: string): Interval[] {
  return busyBetween(events, atLocal(date, 0, timeZone), atLocal(addDays(date, 1), 0, timeZone));
}

export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

/** [from, to] の中で、length 分の空きが最初に取れる時刻。 */
export function firstGap(busy: Interval[], from: number, to: number, lengthMinutes: number): number | null {
  const length = lengthMinutes * MINUTE;
  const starts = [from, ...busy.map(([, e]) => e)].filter((t) => t >= from && t + length <= to).sort((a, b) => a - b);
  for (const t of starts) {
    const start = ceilTo(t, 15);
    if (start + length > to) continue;
    if (!busy.some(([s, e]) => start < e && start + length > s)) return start;
  }
  return null;
}

/** 希望時刻に最も近い空き枠。時刻の間隔は生活上の初期案で医学的な最適値ではない。 */
export function nearestGap(busy: Interval[], from: number, to: number, lengthMinutes: number, preferred: number): number | null {
  const candidates: number[] = [];
  for (let at = ceilTo(from, 15); at + lengthMinutes * MINUTE <= to; at += 15 * MINUTE) {
    if (!busy.some(([s, e]) => at < e && at + lengthMinutes * MINUTE > s)) candidates.push(at);
  }
  return candidates.sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred) || a - b)[0] ?? null;
}

/** [from, to] の中の、minMinutes 分以上の空き時間。 */
export function gaps(busy: Interval[], from: number, to: number, minMinutes: number): Interval[] {
  const result: Interval[] = [];
  let cursor = from;
  for (const [s, e] of mergeIntervals(busy)) {
    if (e <= cursor) continue;
    if (s > cursor) result.push([cursor, Math.min(s, to)]);
    cursor = Math.max(cursor, e);
    if (cursor >= to) break;
  }
  if (cursor < to) result.push([cursor, to]);
  return result.filter(([s, e]) => e - s >= minMinutes * MINUTE);
}

export interface MealTimes {
  breakfast: number;
  /** 起きてから最初の予定までが短く、さっと食べられるものを勧める日。 */
  breakfastQuick: boolean;
  lunch: number;
  dinner: number;
  needsConfirmation: ("breakfast" | "lunch" | "dinner")[];
}

/** 夕食開始は就寝3時間前を仮案に逆算。Gu 2020はこの3時間値や睡眠改善を検証していない。 */
export function mealTimes(input: RhythmInput, wakeToday: number, windDown: number, bedtime = windDown + 60 * MINUTE,
  pins: Partial<Record<"breakfast" | "lunch" | "dinner", number>> = {}): MealTimes {
  const { date, timeZone } = input;
  // 深夜就寝の日の夕食候補は翌暦日に入る。翌日分の予定も切り落とさない。
  const busy = busyBetween(input.events, Math.min(atLocal(date, 0, timeZone), wakeToday),
    Math.max(atLocal(addDays(date, 1), 0, timeZone), bedtime));
  const first = firstFixedEvent(input);
  let breakfast = ceilTo(wakeToday + 30 * MINUTE, 15);
  let breakfastQuick = false;
  if (first && breakfast + 15 * MINUTE > parse(first.start)) {
    breakfast = ceilTo(wakeToday + 10 * MINUTE, 5);
    breakfastQuick = true;
  }
  const lunchGap = firstGap(busy, atLocal(date, 11 * 60 + 30, timeZone), atLocal(date, 13 * 60 + 30, timeZone), 30);
  let lunch = lunchGap ?? atLocal(date, 12 * 60, timeZone);
  if (pins.breakfast !== undefined) { breakfast = pins.breakfast; breakfastQuick = false; }
  if (pins.lunch !== undefined) lunch = pins.lunch;
  // 通話で確認した食事の実績を優先する。予定時刻を実績として扱わない。
  if (input.meals.breakfast?.eaten && input.meals.breakfast.at) breakfast = parse(input.meals.breakfast.at);
  if (input.meals.lunch?.eaten && input.meals.lunch.at) lunch = parse(input.meals.lunch.at);
  const dinnerTarget = floorTo(bedtime - 180 * MINUTE, 15);
  const dinnerBusy: Interval[] = [...busy, [breakfast, breakfast + (breakfastQuick ? 10 : 20) * MINUTE], [lunch, lunch + 30 * MINUTE]];
  const dinnerFrom = Math.max(wakeToday, lunch + 30 * MINUTE, dinnerTarget - 90 * MINUTE);
  const dinnerTo = Math.min(windDown, dinnerTarget + 90 * MINUTE);
  // 入浴候補の90〜120分前開始窓を残せる食事枠を先に探す。ただし入浴のために食事を削らない。
  const dinnerGap = nearestGap([...dinnerBusy, [bedtime - 120 * MINUTE, bedtime - 60 * MINUTE]], dinnerFrom, dinnerTo, 45, dinnerTarget)
    ?? nearestGap(dinnerBusy, dinnerFrom, dinnerTo, 45, dinnerTarget);
  // 空きがないときも食事を消さず相談として残す。就寝を遅らせて帳尻を合わせない。
  let dinner = pins.dinner ?? dinnerGap ?? dinnerTarget;
  if (input.meals.dinner?.eaten && input.meals.dinner.at) dinner = parse(input.meals.dinner.at);
  const needsConfirmation: MealTimes["needsConfirmation"] = [];
  const overlaps = (start: number, length: number) => busy.some(([s, e]) => start < e && start + length * MINUTE > s);
  if (!input.meals.breakfast?.eaten && overlaps(breakfast, breakfastQuick ? 10 : 20)) needsConfirmation.push("breakfast");
  if (!input.meals.lunch?.eaten && ((pins.lunch === undefined && lunchGap === null) || overlaps(lunch, 30))) needsConfirmation.push("lunch");
  if (!input.meals.dinner?.eaten && ((pins.dinner === undefined && dinnerGap === null) || overlaps(dinner, 45))) needsConfirmation.push("dinner");
  return { breakfast, breakfastQuick, lunch, dinner, needsConfirmation };
}
