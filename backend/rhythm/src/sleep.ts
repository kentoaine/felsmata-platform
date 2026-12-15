import { MINUTE, addDays, atLocal, floorTo, localDate, localMinuteOfDay, median, parse, planDateFor } from "./time.js";
import type { CalendarEvent, Profile, RhythmInput, SleepPlanning, SleepRecord } from "./types.js";

/** 成人の一般的な目安（AASM/SRS 2015）。個人の必要量を観測値から診断しない。 */
export const MIN_SLEEP_NEED_MINUTES = 420;
export const DEFAULT_PROFILE: Profile = {
  sleepNeedMinutes: 450, chronotype: null, prepMinutes: 60, sleepLatencyMinutes: 15,
  windDownMinutes: 60, wakeDriftMinutes: 60, napLatestStartMinute: 15 * 60 + 30,
  defaultWakeMinute: 7 * 60 + 30,
};
export function sleepNeed(profile: Profile): number {
  return Number.isFinite(profile.sleepNeedMinutes) ? Math.max(profile.sleepNeedMinutes, MIN_SLEEP_NEED_MINUTES) : DEFAULT_PROFILE.sleepNeedMinutes;
}
function asleepMinutes(record: SleepRecord): number {
  return record.asleepMinutes ?? (parse(record.end) - parse(record.start)) / MINUTE;
}
function validRecord(record: SleepRecord, timeZone: string): boolean {
  const start = Date.parse(record.start), end = Date.parse(record.end), duration = (end - start) / MINUTE;
  return Number.isFinite(start) && Number.isFinite(end) && duration > 0 && duration <= 24 * 60
    && localDate(end, timeZone) === record.date && Number.isFinite(asleepMinutes(record))
    && asleepMinutes(record) >= 0 && asleepMinutes(record) <= Math.round(duration);
}
/** 同じ起床日の重複は一夜。測定値を優先し、短い昼寝で主睡眠を置き換えない。 */
export function recentSleep(input: RhythmInput): SleepRecord[] {
  const byDate = new Map<string, SleepRecord>();
  for (const record of input.sleep) {
    if (record.date < addDays(input.date, -13) || record.date > input.date || !validRecord(record, input.timeZone)
      || parse(record.end) > parse(input.now)) continue;
    const prior = byDate.get(record.date);
    if (!prior || (record.source === "wearable" && prior.source !== "wearable")
      || (record.source === prior.source && asleepMinutes(record) > asleepMinutes(prior))) byDate.set(record.date, record);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
/** 23:50と00:10の中央値は00:00。単純な数値中央値の正午化を防ぐ。 */
export function clockMedian(minutes: number[]): number | null {
  if (!minutes.length) return null;
  const offset = (a: number, b: number) => ((a - b + 2160) % 1440) - 720;
  const pivot = [...minutes].sort((a, b) => minutes.reduce((s, m) => s + Math.abs(offset(m, a)), 0)
    - minutes.reduce((s, m) => s + Math.abs(offset(m, b)), 0) || a - b)[0]!;
  return (Math.round(median(minutes.map((m) => pivot + offset(m, pivot)))!) + 1440) % 1440;
}
export function sleepBaseline(input: RhythmInput): SleepPlanning["baseline"] {
  const nights = recentSleep(input), enough = nights.length >= 3;
  return { windowDays: 14, observedNights: nights.length, missingNights: 14 - nights.length,
    bedtimeMinute: enough ? clockMedian(nights.map((r) => localMinuteOfDay(parse(r.start), input.timeZone))) : null,
    wakeMinute: enough ? clockMedian(nights.map((r) => localMinuteOfDay(parse(r.end), input.timeZone))) : null,
    sleepMinutes: enough ? Math.round(median(nights.map(asleepMinutes))!) : null };
}
export function lastNight(input: RhythmInput): SleepRecord | undefined {
  return recentSleep(input).find((r) => r.date === input.date && parse(input.now) - parse(r.end) <= 24 * 60 * MINUTE);
}
/** 昨夜の目標との差。欠測は0で返すが、contextFreshnessで不明と区別する。 */
export function sleepDebt(input: RhythmInput): number {
  const record = lastNight(input);
  return record ? Math.max(0, Math.round(sleepNeed(input.profile) - asleepMinutes(record))) : 0;
}
export function habitualWakeMinute(sleep: SleepRecord[], timeZone: string): number | null {
  const records = [...new Map(sleep.filter((r) => validRecord(r, timeZone)).map((r) => [r.date, r])).values()]
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 14);
  return records.length < 3 ? null : clockMedian(records.map((r) => localMinuteOfDay(parse(r.end), timeZone)));
}
export function firstFixedEvent(input: RhythmInput, date = input.date): CalendarEvent | undefined {
  const eventDate = (start: string) => input.reserveMorningPrep
    ? planDateFor(start, input.timeZone) : localDate(parse(start), input.timeZone);
  return input.events.filter((e) => e.fixed && !e.allDay && e.category !== "free" && eventDate(e.start) === date)
    .sort((a, b) => parse(a.start) - parse(b.start))[0];
}
const validClock = (minute: number | undefined): minute is number => minute !== undefined && Number.isFinite(minute) && minute >= 0 && minute < 1440;
/** 呼出元の現在値を使う。日付や分が不正な入力を別の日へ繰り越さない。 */
export function datedWakeMinute(input: RhythmInput, date: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return undefined;
  return input.wakeOverrides?.filter((item) => item.date === date && Number.isInteger(item.wakeMinute) && validClock(item.wakeMinute)).at(-1)?.wakeMinute;
}
export interface WakeOverrideConflict {
  date: string; wakeMinute: number; eventIds: string[]; nonexistentTime: boolean;
}
function bedtimeBeforeWake(wake: number, minute: number, timeZone: string): number {
  const day = localDate(wake, timeZone), sameDay = atLocal(day, minute, timeZone);
  return sameDay < wake ? sameDay : atLocal(addDays(day, -1), minute, timeZone);
}
function wakeSelection(input: RhythmInput, date: string): { at: number; source: SleepPlanning["wakeSource"]; conflict?: WakeOverrideConflict } {
  const { profile, timeZone } = input, habitual = sleepBaseline(input).wakeMinute;
  const override = datedWakeMinute(input, date);
  const first = firstFixedEvent(input, date);
  const byEvent = first ? parse(first.start) - profile.prepMinutes * MINUTE : Number.POSITIVE_INFINITY;
  if (override !== undefined) {
    const at = atLocal(date, override, timeZone);
    const nonexistentTime = localDate(at, timeZone) !== date || localMinuteOfDay(at, timeZone) !== override;
    if (nonexistentTime) {
      // 夏時間の欠けた時計時刻を別の明示時刻へ正規化しない。通常案を仮置きして確認する。
      return { ...wakeSelection({ ...input, wakeOverrides: undefined }, date),
        conflict: { date, wakeMinute: override, eventIds: [], nonexistentTime: true } };
    }
    const eventIds = first && byEvent < at ? [first.id] : [];
    // 一日だけの明示時刻は予定に合わせて勝手に前倒ししない。
    return { at, source: "confirmed", ...(eventIds.length
      ? { conflict: { date, wakeMinute: override, eventIds, nonexistentTime: false } } : {}) };
  }
  const confirmed = validClock(profile.fixedWakeMinute);
  let regular = atLocal(date, confirmed ? profile.fixedWakeMinute! : habitual ?? profile.defaultWakeMinute, timeZone);
  // 許容ずれを毎朝必ず加算しない。本人の就寝希望で睡眠を確保する時だけ範囲内で相談案を作る。
  if (!confirmed && validClock(profile.preferredBedtimeMinute)) {
    const afterPreferred = bedtimeBeforeWake(regular, profile.preferredBedtimeMinute, timeZone)
      + (sleepNeed(profile) + profile.sleepLatencyMinutes) * MINUTE;
    regular = Math.max(regular, Math.min(afterPreferred, regular + Math.max(0, profile.wakeDriftMinutes) * MINUTE));
  }
  const source = byEvent < regular ? "schedule" : confirmed ? "confirmed" : habitual !== null ? "history" : "default";
  return { at: confirmed ? Math.min(regular, byEvent) : floorTo(Math.min(regular, byEvent), 15), source };
}
export function wakeTime(input: RhythmInput, date: string): number { return wakeSelection(input, date).at; }
export interface SleepWindow {
  wakeToday: number; wakeTomorrow: number; latestBedtime: number; windDown: number; caffeineCutoff: number;
  debt: number; planning: SleepPlanning;
  /** 内部計算用。睡眠pinの再計算で日付指定の予定衝突を消さない。 */
  wakeConflicts: WakeOverrideConflict[];
  wakeTodayActual: boolean;
}
export function sleepWindow(input: RhythmInput): SleepWindow {
  const { profile, timeZone } = input, today = lastNight(input), baseline = sleepBaseline(input);
  const selectedToday = wakeSelection(input, input.date);
  const wakeToday = today ? parse(today.end) : selectedToday.at;
  const selected = wakeSelection(input, addDays(input.date, 1)), wakeTomorrow = selected.at;
  const wakeConflicts = [...(!today && selectedToday.conflict ? [selectedToday.conflict] : []), ...(selected.conflict ? [selected.conflict] : [])];
  const required = floorTo(wakeTomorrow - (sleepNeed(profile) + profile.sleepLatencyMinutes) * MINUTE, 15);
  const preferred = validClock(profile.preferredBedtimeMinute) ? bedtimeBeforeWake(wakeTomorrow, profile.preferredBedtimeMinute, timeZone) : null;
  const latestBedtime = preferred === null ? required : Math.min(required, preferred);
  const debt = sleepDebt(input), earlier = input.offerRest || debt >= 60 || profile.chronotype === "early" ? 30 : 0;
  const windDown = latestBedtime - (profile.windDownMinutes + earlier) * MINUTE;
  const conflictingEventIds = [...new Set([...input.events.filter((e) => e.category !== "free" && (!e.allDay || e.fixed)
    && parse(e.start) < wakeTomorrow && parse(e.end) > latestBedtime).map((e) => e.id), ...wakeConflicts.flatMap((conflict) => conflict.eventIds)])];
  const preferredBedtimeConflict = preferred !== null && preferred > required;
  const habitualBed = baseline.bedtimeMinute === null ? null : bedtimeBeforeWake(wakeTomorrow, baseline.bedtimeMinute, timeZone);
  const planning: SleepPlanning = { goalMinutes: sleepNeed(profile),
    goalConfirmed: profile.sleepGoalConfirmed === true && Number.isFinite(profile.sleepNeedMinutes) && profile.sleepNeedMinutes >= MIN_SLEEP_NEED_MINUTES,
    baseline, wakeSource: selected.source, bedtimeAdvanceMinutes: habitualBed === null ? null : Math.max(0, Math.round((habitualBed - latestBedtime) / MINUTE)),
    preferredBedtimeConflict, conflictingEventIds, needsReplanning: conflictingEventIds.length > 0 || preferredBedtimeConflict || wakeConflicts.length > 0 };
  return { wakeToday, wakeTomorrow, latestBedtime, windDown, caffeineCutoff: latestBedtime - 6 * 60 * MINUTE, debt, planning, wakeConflicts, wakeTodayActual: today !== undefined };
}
