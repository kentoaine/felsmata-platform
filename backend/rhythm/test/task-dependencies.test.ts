import { describe, expect, it } from "vitest";
import { planAdjustmentConflicts } from "../src/adjustments.js";
import { buildPlan } from "../src/plan.js";
import type { RhythmInput, TaskItem } from "../src/types.js";
import { student } from "./fixtures.js";

const at = (hour: string) => `2026-11-02T${hour}:00+09:00`;
const prior: TaskItem = { id: "prior", title: "調査", remainingMinutes: 40 };
const next: TaskItem = { id: "next", title: "提出", remainingMinutes: 30, prerequisiteTaskIds: [prior.id] };
const horizon = { knownThrough: at("23:59"), intervals: [] };
const input = (tasks: TaskItem[], extra?: Partial<RhythmInput>) =>
  student({ now: at("07:00"), sleep: [], tasks, ...extra });

describe("task prerequisites", () => {
  it.each([false, true])("places the entire predecessor before an earlier-due successor (forecast=%s)", async forecast => {
    const plan = await buildPlan(input([{ ...next, dueAt: at("19:00") }, prior],
      forecast ? { futureAvailability: horizon } : {}));
    const work = plan.slots.flatMap(s => s.chosen?.taskId ? [s.chosen] : []);
    const before = work.filter(w => w.taskId === prior.id);
    const after = work.filter(w => w.taskId === next.id);
    expect(after.length).toBeGreaterThan(0);
    expect(before.reduce((sum, w) => sum + (Date.parse(w.end) - Date.parse(w.start)) / 60000, 0)).toBe(40);
    expect(Math.max(...before.map(w => Date.parse(w.end)))).toBeLessThanOrEqual(Math.min(...after.map(w => Date.parse(w.start))));
    if (forecast) expect(plan.deadlineAllocations?.map(row => row.taskId)).toEqual([next.id]);
  });

  it.each([false, true])("completes both branches before a dependent task (forecast=%s)", async forecast => {
    const second = { ...prior, id: "second", remainingMinutes: 20 };
    const successor = { ...next, prerequisiteTaskIds: [prior.id, second.id], dueAt: at("21:00") };
    const plan = await buildPlan(input([successor, second, prior], forecast ? { futureAvailability: horizon } : {}));
    const work = plan.slots.flatMap(s => s.chosen?.taskId ? [s.chosen] : []);
    const after = work.find(w => w.taskId === next.id);
    expect(after).toBeDefined();
    const before = work.filter(w => after && Date.parse(w.end) <= Date.parse(after.start));
    for (const task of [prior, second]) expect(before.filter(w => w.taskId === task.id)
      .reduce((sum, w) => sum + (Date.parse(w.end) - Date.parse(w.start)) / 60000, 0)).toBe(task.remainingMinutes);
  });

  it.each([false, true])("keeps an unsplittable predecessor and dependent out of disconnected windows (forecast=%s)", async forecast => {
    const large = { ...prior, remainingMinutes: 150, splittable: false, minBlockMinutes: 60 };
    const calendar = ["08", "10", "12", "14", "16", "18", "20", "22"].map(hour => ({
      id: hour, title: "予定", start: at(hour + ":00"), end: at(hour + ":40"), fixed: true, category: "work" as const,
    }));
    const plan = await buildPlan(input([{ ...next, dueAt: at("23:00") }, large], {
      events: calendar, ...(forecast ? { futureAvailability: horizon } : {}),
    }));
    expect(plan.slots.flatMap(s => s.candidates.filter(c => c.taskId))).toEqual([]);
    if (forecast) expect(plan.deadlineAllocations).toContainEqual(expect.objectContaining({ taskId: next.id, unplacedMinutes: 30 }));
  });

  it("removes unknown prerequisites, wait chains, cycles, and their accepted moves from placements", async () => {
    const tasks = [{ ...prior, waitingOnOthers: true }, next, { ...next, id: "missing", prerequisiteTaskIds: ["outside"] },
      { ...next, id: "a", prerequisiteTaskIds: ["b"] }, { ...next, id: "b", prerequisiteTaskIds: ["a"] }];
    const pin = { targetId: "pin", kind: "task" as const, taskId: next.id, originalStart: at("13:30"),
      originalEnd: at("14:00"), action: "move" as const, start: at("16:30"), end: at("17:00") };
    const plan = await buildPlan(input(tasks, { adjustments: [pin], futureAvailability: horizon }));
    expect(plan.slots.flatMap(s => s.candidates.filter(c => c.taskId))).toEqual([]);
    expect(plan.deadlineAllocations).toEqual([]);
  });

  it("reconciles successor candidates after a chooser replaces prerequisite work", async () => {
    const plan = await buildPlan(input([{ ...next, dueAt: at("19:00") }, prior], { futureAvailability: horizon }), {
      choose: data => Promise.resolve(data.slots.map(slot => ({
        slotId: slot.id, choice: slot.candidates.some(c => c.choice === "task" && c.title.startsWith(prior.title)) ? "walk" : "task",
      }))),
    });
    expect(plan.slots.flatMap(s => s.candidates.filter(c => c.taskId === next.id))).toEqual([]);
    expect(plan.deadlineAllocations).toContainEqual(expect.objectContaining({ taskId: next.id, todayMinutes: 0, unplacedMinutes: 30 }));
  });

  it("accepts a move after both reserved prerequisites and rejects a move before either completes", () => {
    const second = { ...prior, id: "second", remainingMinutes: 20 };
    const move = (id: string, start: string, end: string) => ({
      targetId: id, taskId: id, kind: "task" as const, action: "move" as const, start: at(start), end: at(end),
      originalStart: at(start), originalEnd: at(end),
    });
    const day = input([prior, second, { ...next, prerequisiteTaskIds: [prior.id, second.id] }], {
      events: [], adjustments: [move(prior.id, "09:20", "10:00"), move(second.id, "10:40", "11:00")],
    });
    expect(planAdjustmentConflicts(day, move(next.id, "10:05", "10:35"))).toBe(true);
    expect(planAdjustmentConflicts(day, move(next.id, "13:30", "14:00"))).toBe(false);
  });

  it("does not treat an elapsed task reservation as evidence of prerequisite completion", async () => {
    const pin = { targetId: "past", kind: "task" as const, taskId: prior.id, originalStart: at("08:00"),
      originalEnd: at("08:40"), action: "move" as const, start: at("13:00"), end: at("13:40") };
    const plan = await buildPlan(input([prior, next], { now: at("16:15"), adjustments: [pin] }));
    expect(plan.slots.flatMap(s => s.candidates.filter(c => c.taskId === next.id))).toEqual([]);
  });

  it("does not release future work while the prerequisite fails to fit", async () => {
    const later = "2026-11-03T18:00:00+09:00";
    const plan = await buildPlan(input([{ ...next, dueAt: later }, { ...prior, remainingMinutes: 2000 }], {
      futureAvailability: { knownThrough: later, intervals: [{ start: "2026-11-03T09:00:00+09:00", end: later }] },
    }));
    expect(plan.deadlineAllocations).toContainEqual(expect.objectContaining({ taskId: next.id, days: [], unplacedMinutes: 30 }));
  });
});
