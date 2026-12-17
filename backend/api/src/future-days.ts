import { addDays, atLocal, capacityFor, FOCUS_MS, futureWorkday, localIso, withFocusBreaks, withoutInterval, type Block, type CalendarEvent, type PlacementCapacity, type FreeWindow, type PendingStep, type Profile, type RhythmInput } from "@felsmata/rhythm";
import { agreedBlocks, type AgreedAction } from "./agreed-blocks";
import type { BusyInterval } from "./models";
import { commonTimes, intersect, localInterval, timeBandsFor, toWindow, type TimePreference } from "./time-preferences";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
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
  agreements?: AgreedAction[];
  capacity?: PlacementCapacity;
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
 * 25 分入る空きを渡し、休憩・締切・枠数の上限は配分側で適用する。`knownThrough` は最後の日の翌 0 時（含まない）。
 */
export function futureAvailabilityFor(input: FutureInput) {
  const furthest = addDays(input.date, FUTURE_MAX_DAYS);
  const last = input.through < input.date ? input.date : input.through < furthest ? input.through : furthest;
  const events = fixedEvents(input.busy);
  const noTask = input.busy.filter((item) => item.noTaskOnly).map(({ start, end }) => ({ start, end }));
  const intervals: { start: string; end: string }[] = [];
  const bedtimes = new Map<string, string>();
  const reserved: { taskId: string; start: string; end: string }[] = [];
  const excluded: { taskId: string; start: string; end: string }[] = [];
  const loads = [...new Set(input.taskLoads?.flatMap(task => task.loads))];
  let tomorrow: {
    windows: FreeWindow[]; blocks: Block[]; avoidAll: FreeWindow[]; startWindows: FreeWindow[]; suits: FreeWindow[]; bedtimeAt: string;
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
    bedtimes.set(date, day.bedtimeAt);
    const first = intervals.length;
    intervals.push(...day.intervals.filter(w => Date.parse(w.end) - Date.parse(w.start) >= FOCUS_MS));
    const agreements = input.agreements?.filter(a => a.date === date) ?? [];
    if (date === nextDate || agreements.length) {
      const available = avoid.length ? futureWorkday(dayInput) : day;
      const capacity = input.capacity ?? capacityFor(null, null);
      const held = agreedBlocks(agreements, available.intervals.map(toWindow), midnight, capacity);
      for (const block of held.blocks) {
        if (block.taskId) reserved.push({ taskId: block.taskId, ...localInterval(block, input.timeZone) });
      }
      if (date === nextDate) {
        const blocks = withFocusBreaks(held.blocks, held.windows, capacity);
        tomorrow = {
          windows: blocks.reduce(withoutInterval, held.windows), blocks, avoidAll: commonTimes(bands, "avoid"),
          startWindows: intervals.slice(first).map(toWindow), suits: commonTimes(bands, "suits", loads), bedtimeAt: day.bedtimeAt,
        };
      }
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
  for (const agreement of input.agreements ?? []) {
    if (agreement.date <= input.date) continue;
    excluded.push({ taskId: agreement.taskId, start: localIso(atLocal(input.date, 0, input.timeZone), input.timeZone),
      end: localIso(agreement.at, input.timeZone) });
  }
  return { knownThrough: localIso(atLocal(addDays(last, 1), 0, input.timeZone), input.timeZone), intervals, bedtimes,
    ...(reserved.length ? { reserved } : {}), ...(excluded.length ? { excluded } : {}), ...(tomorrow ? { tomorrow } : {}) };
}
