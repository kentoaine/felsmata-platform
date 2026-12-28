import { equal, ok } from "node:assert/strict";
import { addDays } from "@felsmata/rhythm";
import type { PlanningTask } from "../src/models";
import { buildDayPlan, type DayPlanInput } from "../src/planning/day-plan";
import { prepareDay } from "../src/planning/day-projection";
import { studentDay } from "./planning/student-day";
import { unsized } from "./tasks/fake-task-tree";

const { now, timeZone, profile } = studentDay("08:00", "usual");
const date = now.slice(0, 10);
const at = (offset: number, time: string) => addDays(date, offset) + "T" + time + ":00+09:00";

function busy(i: number) {
  const hold = (from: string, to: string) => ({ start: at(i, from), end: at(i, to), title: "", noTaskOnly: true });
  return i % 7 >= 5 ? [hold("07:00", "10:00"), hold("13:00", "14:00"), hold("17:00", "23:59")]
    : [hold("07:00", "19:00"), hold("22:00", "23:59")];
}

function workload(topic: "evening" | "progress"): DayPlanInput {
  const firstDue = topic === "evening" ? 4 : 3;
  const tasks = Array.from({ length: 8 }, (_, i): PlanningTask => {
    const id = "k" + String(i);
    const goal = { ...unsized, id: id + "g", parent_id: null, title: "提出", position: 0, is_action: false, done_at: null, phase_key: null };
    return {
      id, title: "課題" + String(i), goal: "", load: "normal", status: "open", created_at: now, updated_at: now,
      due_at: at(firstDue + 3 * i, "17:00"), completed_at: null, decompose_failed: false, fm_task_steps: [], fm_task_phases: [],
      fm_task_nodes: [goal, ...Array.from({ length: i < 4 ? 8 : 7 }, (_, position) => ({
        ...goal, id: id + String(position), title: "作業" + String(position), position, parent_id: goal.id, is_action: true,
        minutes: 30, minutes_source: "stated", demand_cognitive: position % 2 ? 2 : 3, splittable: true,
      } as const))],
    };
  });
  const dates = new Set([1, 2, 3].map(i => addDays(date, -i)));
  const placements = new Map(tasks.map(t => [t.id + "0", { dates, elapsed: true }]));
  const answered = new Map<string, string>();
  if (topic === "progress") answered.set("evening-" + date, "free");
  return {
    now, timeZone, profile, sleep: [], capacity: { version: 1 }, meals: { lunch: 13 * 60, dinner: 18 * 60 },
    events: busy(0), future: { through: addDays(date, 42), calendarChecked: true, busy: Array.from({ length: 42 }, (_, i) => busy(i + 1)).flat() },
    tasks, questions: { pending: [], answered, progress: { asked: [], placements } },
  };
}

for (const topic of ["evening", "progress"] as const) {
  const input = workload(topic);
  const { engine } = prepareDay(input);
  equal(engine.days.length, 43);
  ok(engine.days.every((day, i) => day.freeMinutes === (i % 7 >= 5 ? 360 : 180)));
  equal(engine.tasks.length, 8);
  equal(engine.tasks.flatMap(t => t.actions).length, 60);
  const times: number[] = [];
  for (let i = -20; i < 100; i++) {
    const start = performance.now();
    const { decision, spread } = await buildDayPlan(input);
    const elapsed = performance.now() - start;
    equal(decision.question?.topic, topic);
    equal(decision.progress?.length, 60);
    equal(decision.milestones.length, 8);
    equal(decision.startBy.filter(s => s.day).length, 8);
    equal(decision.incompleteStartByTaskIds, undefined);
    equal(spread?.filter(s => s.horizonComplete && !s.unplacedMinutes).length, 8);
    if (i >= 0) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  const lower = times[49], upper = times[50], p95 = times[94];
  ok(lower !== undefined && upper !== undefined && p95 !== undefined);
  const milliseconds = { median: (lower + upper) / 2, p95, max: times.at(-1) };
  process.stdout.write(JSON.stringify({ topic, plans: times.length, milliseconds }) + "\n");
  ok(p95 <= 150, "8課題・60行動・先読み42日の計画で95パーセンタイルが150msを超えました");
}
