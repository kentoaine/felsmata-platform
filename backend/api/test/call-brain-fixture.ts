import { assert } from "vitest";
import { buildDayPlan } from "../src/day-plan";
import { fakeNode } from "./fake-task-tree";
import { instant, studentDay } from "./student-day";
import { taskRow } from "./task-tree-api";

export async function exampleCallDay() {
  const task = taskRow({ title: "原稿", load: "light", due_at: instant("09:55") });
  const node = fakeNode(task, "図を選ぶ", { minutes: 20, minutes_source: "stated", splittable: false });
  const input = {
    ...studentDay("09:00", "usual"), tasks: [task], events: [{ title: "非公開の用件", start: instant("10:00"), end: instant("11:00") }],
    future: { through: "2026-12-09", calendarChecked: true, busy: [] },
  };
  const plan = await buildDayPlan(input, "call");
  assert(plan.callProjection);
  const projection = plan.callProjection;
  return { projection, task, node, events: input.events };
}
