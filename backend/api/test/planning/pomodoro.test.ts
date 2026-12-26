import { expect, it } from "vitest";
import { buildDayPlan } from "../../src/planning/day-plan";
import { fakeNode } from "../tasks/fake-task-tree";
import { instant, studentDay } from "./student-day";
import { taskRow } from "../tasks/task-tree-api";

async function focus(minutes: number[], heavy = false, end = "12:00") {
  const task = taskRow({ load: heavy ? "heavy" : "normal", due_at: instant(end) });
  for (const [index, value] of minutes.entries()) {
    fakeNode(task, String(index), { position: index, minutes: value, minutes_source: "stated", splittable: true });
  }
  const plan = await buildDayPlan({ ...studentDay("09:00", heavy ? "short" : "usual"), tasks: [task], dayStart: instant("07:00"), events: [] });
  return plan.blocks.map(b => [b.kind, (b.start - Date.parse(instant("09:00"))) / 60_000, (b.end - b.start) / 60_000]);
}

it("25分の行動を2つ続けたら50分で10分休む", async () => {
  expect(await focus([25, 25, 5])).toEqual([["focus", 0, 25], ["focus", 25, 25], ["break", 50, 10], ["focus", 60, 5]]);
});

it("5分と45分でも同じ50分で休む", async () => {
  expect(await focus([5, 45])).toEqual([["focus", 0, 5], ["focus", 5, 45], ["break", 50, 10]]);
});

it("帯より一段重い作業の直後は10分休み、重い作業を続けない", async () => {
  const [first, pause, second] = await focus([25, 25], true);
  expect(first).toEqual(["focus", 0, 25]);
  expect(pause).toEqual(["break", 25, 10]);
  expect(second?.[1]).toBeGreaterThanOrEqual(85);
});

it("途中の休憩を含めても、長い行動を実際の分数分だけ置く", async () => {
  expect(await focus([80])).toEqual([["focus", 0, 50], ["break", 50, 10], ["focus", 60, 30]]);
});

it("分割できないほど短いすき間と過ぎた締切の後には入れない", async () => {
  expect(await focus([25], false, "09:09")).toEqual([]);
  expect(await focus([25], false, "08:59")).toEqual([]);
});
