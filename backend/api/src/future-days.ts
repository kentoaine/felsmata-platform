import { addDays, atLocal, futureWorkday, localIso, type CalendarEvent, type Profile, type RhythmInput } from "@felsmata/rhythm";
import type { BusyInterval } from "./models";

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
export function futureAvailabilityFor(input: FutureInput): NonNullable<RhythmInput["futureAvailability"]> & {
  fullTomorrow?: Pick<ReturnType<typeof futureWorkday>, "intervals" | "bedtimeAt">;
} {
  const furthest = addDays(input.date, FUTURE_MAX_DAYS);
  const last = input.through < input.date ? input.date : input.through < furthest ? input.through : furthest;
  const events = fixedEvents(input.busy);
  const noTask = input.busy.filter((item) => item.noTaskOnly).map(({ start, end }) => ({ start, end }));
  const intervals: { start: string; end: string }[] = [];
  const nextDate = addDays(input.date, 1);
  let fullTomorrow;
  for (let date = nextDate; date <= last; date = addDays(date, 1)) {
    const midnight = atLocal(date, 0, input.timeZone);
    // 前日の夜勤が明け方まで続く場合を拾うため、前日の 0 時から翌日の終わりまでに触れる予定だけを渡す。
    const [from, to] = [midnight - DAY, midnight + 2 * DAY];
    const day = futureWorkday({
      date, timeZone: input.timeZone, now: localIso(midnight, input.timeZone), profile: input.profile,
      reserveMorningPrep: input.reserveMorningPrep, events: overlapping(events, from, to),
      noTaskIntervals: overlapping(noTask, from, to), sleep: [], tasks: [], meals: {}, mealClockMinutes: input.mealClockMinutes,
    });
    if (date === nextDate) fullTomorrow = { intervals: day.intervals, bedtimeAt: day.bedtimeAt };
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
  }
  return { knownThrough: localIso(atLocal(addDays(last, 1), 0, input.timeZone), input.timeZone), intervals, fullTomorrow };
}
