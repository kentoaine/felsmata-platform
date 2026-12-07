import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { butchingCandidates } from "../src/butching.js";
import { allocateDeadlines } from "../src/deadlines.js";
import type { Interval } from "../src/day.js";
import type { TaskItem } from "../src/types.js";
import { student } from "./fixtures.js";

const at = (day: number, clock: string) => `2026-11-0${String(day)}T${clock}:00+09:00`;
const today = (start: string, end: string): Interval => [Date.parse(at(2, start)), Date.parse(at(2, end))];
const task: TaskItem = { id: "r", title: "発表", remainingMinutes: 45, dueAt: at(2, "17:00") };
const knownThrough = at(4, "17:00");

function allocate(tasks: TaskItem[], slots: Interval[], reservations: { taskId: string; start: number; end: number }[] = []) {
  const input = student({ tasks, futureAvailability: {
    knownThrough, intervals: [{ start: at(3, "13:00"), end: at(3, "14:00") }],
  } });
  return allocateDeadlines(input, slots, Date.parse(at(3, "08:00")), reservations, tasks);
}

describe("task attributes", () => {
  it("reads the v2 wire fixture with the planner's field names and values", () => {
    const fixture: unknown = JSON.parse(readFileSync(new URL("../fixtures/task-v2.json", import.meta.url), "utf8"));
    expect(fixture).toMatchObject({ remainingMinutes: 45, importance: 3, urgency: 2,
      splittable: false, deadlineFlexible: false, minBlockMinutes: 15 } satisfies Partial<TaskItem>);
  });

  it("places unsplittable work in the first whole block before its deadline", () => {
    const slots: [Interval, Interval] = [today("13:00", "13:30"), today("14:00", "15:00")];
    const plan = allocate([{ ...task, splittable: false }], slots);
    expect(plan.todayWork).toEqual([{ taskId: task.id, start: slots[1][0], end: Date.parse(at(2, "14:45")) }]);
    expect(plan.allocations[0]).toMatchObject({ todayMinutes: 45, unplacedMinutes: 0 });
  });

  it("leaves the entire task unplaced when only disconnected gaps fit in total", () => {
    const slots = [today("13:00", "13:30"), today("16:40", "17:40")];
    const plan = allocate([{ ...task, splittable: false }], slots);
    expect(plan.todayWork).toEqual([]);
    expect(plan.allocations[0]).toMatchObject({ days: [], unplacedMinutes: 45 });
    expect(allocate([task], slots)).toEqual(allocate([{ ...task, splittable: true }], slots));
    expect(allocate([task], slots).allocations[0]).toMatchObject({ todayMinutes: 45, unplacedMinutes: 0 });
  });

  it("keeps the whole task for tomorrow when today's gaps are shorter", () => {
    const plan = allocate([{ ...task, splittable: false, dueAt: at(4, "17:00") }],
      [today("13:00", "13:30"), today("14:00", "14:30")]);
    expect(plan.todayWork).toEqual([]);
    expect(plan.allocations[0]).toMatchObject({ days: [{ date: "2026-11-03", minutes: 45 }], unplacedMinutes: 0 });
  });

  it("extends reserved work only when its remainder fits beside the reservation", () => {
    const tasks = [{ ...task, splittable: false }];
    const [start, end] = today("14:15", "14:30");
    const reserved = [{ taskId: task.id, start, end }];
    const fits = allocate(tasks, [today("14:00", "14:45")], reserved);
    expect(fits.todayWork).toEqual([
      { taskId: task.id, start: Date.parse(at(2, "14:00")), end: start },
      { taskId: task.id, start: end, end: Date.parse(at(2, "14:45")) },
    ]);
    const apart = allocate(tasks, [today("13:00", "14:00")], reserved);
    expect(apart.todayWork).toEqual([]);
    expect(apart.allocations[0]).toMatchObject({ todayMinutes: 15, unplacedMinutes: 30 });
  });

  it("offers a verified extension for a legacy task and only scope reduction for a fixed deadline", () => {
    function candidates(task: TaskItem) {
      const whatIf = (tasks: TaskItem[]) => allocate(tasks, []).allocations;
      return butchingCandidates({ tasks: [task], events: [], now: Date.parse(at(2, "13:00")), timeZone: "Asia/Tokyo",
        knownThrough: Date.parse(knownThrough), allocations: whatIf([task]), whatIf }).map(c => c.kind);
    }
    expect(candidates(task)).toEqual(["reduce_scope", "extend_deadline"]);
    expect(candidates({ ...task, deadlineFlexible: false })).toEqual(["reduce_scope"]);
  });
});
