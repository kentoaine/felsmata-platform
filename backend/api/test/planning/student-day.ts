import type { TaskLoad } from "@felsmata/rhythm";
import type { DayPlanInput } from "../../src/planning/day-plan";
import type { PlanningTask } from "../../src/models";

const profile = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: null, evening_call_minutes: null,
  metric_sources: {}, onboarded_at: null,
};
export const instant = (clock: string) => `2026-12-07T${clock}:00+09:00`;

function task(id: string, title: string, due_at: string | null, load: TaskLoad, steps: string[]): PlanningTask {
  return {
    id, title, goal: "", due_at, load, status: "open", created_at: "2026-12-01T00:00:00+09:00",
    completed_at: null, decompose_failed: false, fm_task_phases: [],
    fm_task_steps: steps.map((title, position) => ({ id: id + String(position), title, position, done_at: null, phase_id: null })),
  };
}

const tasks = [
  task("A", "人間工学レポート", "2026-12-08T17:00:00+09:00", "heavy",
    ["設問を確かめる", "資料を3件読む", "構成を書く", "本文前半", "本文後半", "見直して提出"]),
  task("B", "ゼミ資料", "2026-12-11T13:00:00+09:00", "heavy",
    ["論文の図を読む", "見出しを並べる", "背景のページ", "結果のページ", "見直す"]),
  task("C", "先生にメール返信", null, "light", ["返信を書く"]),
  task("D", "リール動画の編集", "2026-12-14T23:59:00+09:00", "normal", ["素材を確認", "カット", "テロップ", "書き出し"]),
];

export function studentDay(clock: string, rest: NonNullable<DayPlanInput["rest"]>): DayPlanInput {
  const short = rest === "very_short";
  return {
    now: instant(clock), timeZone: "Asia/Tokyo", profile, rest, dayStart: rest === "unknown" ? undefined : instant("07:30"),
    level: short ? "low" : "steady", score: short ? 35 : 60, axes: short ? { sleep: "low" } : undefined,
    events: ([
      ["10:30", "12:00", "講義"], ["13:00", "14:30", "実験"], ["16:00", "18:00", "研究室"], ["19:00", "21:00", "友人と夕食"],
    ] as const).map(([start, end, title]) => ({ start: instant(start), end: instant(end), title })),
    sleep: rest === "unknown" ? [] : [7, 6, 5, 4, 3, 2].map(day => {
      const date = "2026-12-0" + String(day);
      return { date, start: date + (short && day === 7 ? "T03:00:00+09:00" : "T00:10:00+09:00"), end: date + "T07:30:00+09:00" };
    }),
    tasks, future: { through: "2026-12-14", busy: [] },
  };
}

export const scenes = [
  ["08:00", "usual"], ["08:00", "very_short"], ["15:20", "very_short"], ["21:30", "very_short"], ["08:00", "unknown"],
] as const;
