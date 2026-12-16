import { addDays, atLocal, futureWorkday, localIso, type CalendarEvent, type FreeWindow, type PendingStep, type Profile, type RhythmInput } from "@felsmata/rhythm";
import type { BusyInterval } from "./models";
import { commonTimes, intersect, localInterval, timeBandsFor, toWindow, type TimePreference } from "./time-preferences";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 先の日の空きは、1日につき先頭からこの分数までを見積もりに使う。 */
export const FUTURE_DAY_MINUTES = 250;
/** 今日からこの日数より先の空きは配分に使わない。 */
export const FUTURE_MAX_DAYS = 14;

interface FutureInput {
  /** 計画の日（今日）。 */
  date: string;
  timeZone: string;
  profile: Profile;
  reserveMorningPrep: boolean;
  mealClockMinutes?: RhythmInput["mealClockMinutes"];
  /** 最後の日（その日を含む）。 */
  through: string;
  busy: BusyInterval[];
  timePreferences?: readonly TimePreference[];
  taskLoads?: { taskId: string; loads: PendingStep["load"][] }[];
}

function fixedEvents(busy: BusyInterval[]): CalendarEvent[] {
  return busy.filter((item) => !item.noTaskOnly).map((item, index) => ({
    id: `future-${String(index)}`, title: item.title, start: item.start, end: item.end, category: "unknown", fixed: true,
  }));
}

function overlapping<T extends { start: string; end: string }>(items: T[], from: number, to: number): T[] {
  return items.filter((item) => Date.parse(item.start) < to && from < Date.parse(item.end));
}

/**
 * 明日から `through` までの日ごとの空きを rhythm に作らせ、`futureAvailability` の形にする。
 * 生活ブロック（noTaskOnly）は固定の予定にせず置かない帯として渡すので、起床は前倒しにならない。
 * 日ごとに先頭から {@link FUTURE_DAY_MINUTES} 分で切る。`knownThrough` は最後の日の翌 0 時（含まない）。
 */
export function futureAvailabilityFor(input: FutureInput) {
  const furthest = addDays(input.date, FUTURE_MAX_DAYS);
  const last = input.through < input.date ? input.date : input.through < furthest ? input.through : furthest;
  const events = fixedEvents(input.busy);
  const noTask = input.busy.filter((item) => item.noTaskOnly).map(({ start, end }) => ({ start, end }));
  const intervals: { start: string; end: string }[] = [];
  const excluded: { taskId: string; start: string; end: string }[] = [];
  const loads = [...new Set(input.taskLoads?.flatMap(task => task.loads))];
  let tomorrow: {
    windows: FreeWindow[]; avoidAll: FreeWindow[]; startWindows: FreeWindow[]; suits: FreeWindow[]; bedtimeAt: string;
  } | undefined;
  const nextDate = addDays(input.date, 1);
  for (let date = nextDate; date <= last; date = addDays(date, 1)) {
    const midnight = atLocal(date, 0, input.timeZone);
    // 前日の夜勤が明け方まで続く場合を拾うため、前日の 0 時から翌日の終わりまでに触れる予定だけを渡す。
    const [from, to] = [midnight - DAY, midnight + 2 * DAY];
    const bands = timeBandsFor(date, input.timeZone, input.timePreferences);
    const avoid = commonTimes(bands, "avoid", loads);
    const noTaskIntervals = overlapping(noTask, from, to);
    const dayInput = {
      date, timeZone: input.timeZone, now: localIso(midnight, input.timeZone), profile: input.profile,
      reserveMorningPrep: input.reserveMorningPrep, events: overlapping(events, from, to),
      noTaskIntervals, sleep: [], tasks: [], meals: {}, mealClockMinutes: input.mealClockMinutes,
    };
    const day = futureWorkday({ ...dayInput, noTaskIntervals: [...noTaskIntervals, ...avoid.map(w => localInterval(w, input.timeZone))] });
    const first = intervals.length;
    let left = FUTURE_DAY_MINUTES;
    for (const interval of day.intervals) {
      const length = Math.floor((Date.parse(interval.end) - Date.parse(interval.start)) / MINUTE);
      const use = Math.min(left, length);
      if (use <= 0) break;
      left -= use;
      intervals.push(use === length ? interval : {
        start: interval.start, end: localIso(Date.parse(interval.start) + use * MINUTE, input.timeZone),
      });
    }
    if (date === nextDate) {
      const available = avoid.length ? futureWorkday(dayInput) : day;
      const windows = available.intervals.map(toWindow);
      const suits = commonTimes(bands, "suits", loads);
      const startWindows = intersect(windows, [...avoid, ...suits]).length ? day.intervals : intervals.slice(first);
      tomorrow = {
        windows, avoidAll: commonTimes(bands, "avoid"), startWindows: startWindows.map(toWindow), suits, bedtimeAt: day.bedtimeAt,
      };
    }
    if (input.timePreferences?.length && loads.length > 1) {
      const free = intervals.slice(first).map(toWindow);
      for (const task of input.taskLoads ?? []) {
        for (const w of intersect(free, commonTimes(bands, "avoid", task.loads))) {
          excluded.push({ taskId: task.taskId, ...localInterval(w, input.timeZone) });
        }
      }
    }
  }
  return { knownThrough: localIso(atLocal(addDays(last, 1), 0, input.timeZone), input.timeZone), intervals,
    ...(excluded.length ? { excluded } : {}), ...(tomorrow ? { tomorrow } : {}) };
}
