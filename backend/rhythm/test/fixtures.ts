import { DEFAULT_PROFILE } from "../src/sleep.js";
import type { CalendarEvent, RhythmInput } from "../src/types.js";

const tz = "Asia/Tokyo";

export const events: CalendarEvent[] = [
  { id: "e1", title: "材料工学", start: "2026-11-02T09:00:00+09:00", end: "2026-11-02T10:30:00+09:00", category: "class", fixed: true },
  { id: "e2", title: "演習", start: "2026-11-02T10:40:00+09:00", end: "2026-11-02T12:10:00+09:00", category: "class", fixed: true },
  { id: "e3", title: "研究室", start: "2026-11-02T14:40:00+09:00", end: "2026-11-02T16:10:00+09:00", category: "lab", fixed: true },
  { id: "e4", title: "1限 線形代数", start: "2026-11-03T09:00:00+09:00", end: "2026-11-03T10:30:00+09:00", category: "class", fixed: true },
];

/** 最初の利用者を想定した月曜。昨夜は5時間40分、金曜（11/4）締切のレポートを抱えている。 */
export function student(overrides: Partial<RhythmInput> = {}): RhythmInput {
  return {
    date: "2026-11-02",
    timeZone: tz,
    now: "2026-11-02T12:50:00+09:00",
    profile: { ...DEFAULT_PROFILE },
    events,
    sleep: [
      { date: "2026-11-02", start: "2026-11-02T01:40:00+09:00", end: "2026-11-02T07:20:00+09:00", asleepMinutes: 340, source: "wearable" },
      { date: "2026-11-01", start: "2026-11-01T00:30:00+09:00", end: "2026-11-01T07:30:00+09:00", source: "wearable" },
      { date: "2026-10-31", start: "2026-10-31T00:10:00+09:00", end: "2026-10-31T07:30:00+09:00", source: "wearable" },
      { date: "2026-10-30", start: "2026-10-30T00:20:00+09:00", end: "2026-10-30T07:40:00+09:00", source: "call" },
    ],
    tasks: [{ id: "t1", title: "レポート", dueAt: "2026-11-04T23:59:00+09:00", remainingMinutes: 120 }],
    meals: {},
    ...overrides,
  };
}
