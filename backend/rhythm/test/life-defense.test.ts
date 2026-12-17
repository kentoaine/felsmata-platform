import { describe, expect, it } from "vitest";
import { buildPlan, futureWorkday, type RhythmInput, type RhythmPlan, type SlotChooser } from "../src/index.js";
import { student } from "./fixtures.js";

const at = (day: number, clock: string) => `2026-11-${String(day).padStart(2, "0")}T${clock}:00+09:00`;
const range = (day: number, start: string, end: string) => ({ start: at(day, start), end: at(day, end) });
const noReserve = { leisureMinutes: 0, bufferRatio: 0 };
const todayDue = at(2, "16:00");
const fridayDue = at(6, "17:00");
const futureDays = [3, 4, 5, 6];
const onePerDay = futureDays.map(day => ({ date: at(day, "00:00").slice(0, 10), actionCount: 1 }));
const missing = ["sleep", "hrv", "resting_hr"];

function openIntervals(input: RhythmInput) {
  return futureWorkday(input).intervals.filter(interval => interval.end > input.now);
}

function afternoon(overrides: Partial<RhythmInput> = {}) {
  const input = student({
    now: at(2, "13:00"), sleep: [],
    events: [
      { id: "morning", title: "研究室", category: "lab", fixed: true, ...range(2, "00:00", "15:00") },
      { id: "evening", title: "研究室", category: "lab", fixed: true, ...range(2, "16:00", "23:59") },
    ],
    tasks: [{ id: "report", title: "レポート", remainingActions: 2, dueAt: todayDue }],
    futureAvailability: { knownThrough: at(3, "00:00"), intervals: [] },
    ...overrides,
  });
  expect(openIntervals({ ...input, protection: undefined })).toEqual([range(2, "15:00", "16:00")]);
  return input;
}

function dueToday(leisureMinutes: number) {
  return afternoon({ protection: { leisureMinutes, bufferRatio: 0 } });
}

function twoTasks(heavyDue = fridayDue, measured = true) {
  return afternoon({
    sleep: measured ? student().sleep : [],
    protection: measured ? { ...noReserve, signals: {
      hrv: { today: 35, baseline: [50, 52, 48, 51, 49, 50, 53] },
      restingHr: { today: null, baseline: [] }, selfRating: null,
    } } : noReserve,
    tasks: [
      { id: "heavy", title: "重い課題", remainingActions: 4, load: 5, dueAt: heavyDue },
      { id: "light", title: "軽い課題", remainingActions: 4, load: 2, dueAt: fridayDue },
    ],
    futureAvailability: { knownThrough: at(7, "00:00"), intervals: futureDays.map(day => range(day, "15:00", "16:00")) },
  });
}

function selectedWork(plan: RhythmPlan) {
  return plan.slots.flatMap(({ chosen }) => chosen?.choice === "task"
    ? [{ taskId: chosen.taskId, start: chosen.start, end: chosen.end }] : []);
}

describe("life defense in the published plan", () => {
  it("L1 omits lifeDefense when protection is absent", async () => {
    const plan = await buildPlan(afternoon());
    expect(plan).not.toHaveProperty("lifeDefense");
  });

  it("L2 keeps the original slots and deadline allocations with zero reserves and no measurements", async () => {
    const input = afternoon();
    const original = await buildPlan(input);
    const plan = await buildPlan({ ...input, protection: noReserve });
    expect(plan.slots).toEqual(original.slots);
    expect(plan.deadlineAllocations).toEqual(original.deadlineAllocations);
    expect(plan.lifeDefense?.condition).toMatchObject({ factor: 1, missing });
  });

  it("L3 fits 2 actions before today's deadline", async () => {
    const plan = await buildPlan(dueToday(0));
    expect(plan.deadlineAllocations).toMatchObject([{ taskId: "report", todayActions: 2, unplacedActions: 0 }]);
    expect(plan.lifeDefense?.load).toMatchObject({ level: "tight", ratio: 1, shortageActions: 0 });
  });

  it("L4 reserves the only free hour for leisure and offers to reduce the task by 2 actions", async () => {
    const input = dueToday(60);
    expect(openIntervals(input)).toEqual([]);
    const plan = await buildPlan(input);
    expect(selectedWork(plan)).toEqual([]);
    expect(plan.lifeDefense?.protectedToday).toContainEqual({ kind: "leisure", ...range(2, "15:00", "16:00") });
    expect(plan.deadlineAllocations).toMatchObject([{ taskId: "report", todayActions: 0, unplacedActions: 2 }]);
    expect(plan.lifeDefense?.load).toMatchObject({ level: "overload", shortageActions: 2 });
    expect(plan.lifeDefense?.butching[0]).toEqual({ kind: "reduce_scope", taskId: "report", actionCount: 2, resolvesActions: 2 });
  });

  it("L5 defers the heavy task, keeping a 15-minute margin and 1 light action today", async () => {
    const input = twoTasks();
    expect(openIntervals(input)).toEqual([range(2, "15:00", "15:45")]);
    const chooser: SlotChooser = { choose: ({ slots }) => Promise.resolve(slots.flatMap(s =>
      s.candidates.some(c => c.choice === "task") ? [{ slotId: s.id, choice: "task" as const }] : [])) };
    const plan = await buildPlan(input, chooser);
    expect(plan.sleepDebtMinutes).toBe(110);
    expect(plan.lifeDefense?.policy).toEqual(noReserve);
    expect(plan.lifeDefense?.condition).toEqual({
      factor: 0.8, basis: ["sleep_short", "hrv_below_usual"], missing: ["resting_hr"], selfReported: false,
    });
    expect(plan.lifeDefense?.protectedToday).toContainEqual({ kind: "margin", ...range(2, "15:45", "16:00") });
    expect(plan.lifeDefense?.deferredHeavyTaskIds).toEqual(["heavy"]);
    expect(plan.deadlineAllocations).toMatchObject([
      { taskId: "heavy", todayActions: 0, unplacedActions: 0, days: onePerDay },
      { taskId: "light", todayActions: 1, unplacedActions: 0 },
    ]);
    expect(selectedWork(plan)).toEqual([{ taskId: "light", ...range(2, "15:00", "15:25") }]);
    expect(plan.lifeDefense?.load).toMatchObject({
      level: "tight", ratio: 0.89, shortageActions: 0,
      checkpoints: [{ dueAt: fridayDue, requiredActions: 8, availableActions: 9, ratio: 0.89 }],
    });
    expect(await buildPlan({ ...input, tasks: [...input.tasks].reverse() }, chooser)).toEqual(plan);
  });

  it("L6 retains the heavy task today and evaluates a two-day extension with the selected work held", async () => {
    const plan = await buildPlan(twoTasks(todayDue));
    expect(plan.lifeDefense?.deferredHeavyTaskIds).toEqual([]);
    expect(plan.deadlineAllocations).toMatchObject([
      { taskId: "heavy", todayActions: 1, unplacedActions: 3 },
      { taskId: "light", todayActions: 0, unplacedActions: 0, days: onePerDay },
    ]);
    const today = { dueAt: todayDue, taskIds: ["heavy"], requiredActions: 4, availableActions: 1, ratio: 4 };
    const friday = { dueAt: fridayDue, taskIds: ["light"], requiredActions: 8, availableActions: 9, ratio: 0.89 };
    expect(plan.lifeDefense?.load).toMatchObject({
      level: "overload", ratio: 4, shortageActions: 3, shortTaskIds: ["heavy"], checkpoints: [today, friday], critical: today,
    });
    expect(plan.lifeDefense?.butching).toEqual([
      { kind: "reduce_scope", taskId: "heavy", actionCount: 3, resolvesActions: 3 },
      { kind: "extend_deadline", taskId: "heavy", days: 2, newDueAt: at(4, "16:00"), resolvesActions: 3 },
    ]);
  });

  it("L7 keeps the full work hour and the unprotected plan's assignments when measurements are missing", async () => {
    const input = twoTasks(fridayDue, false);
    expect(openIntervals(input)).toEqual([range(2, "15:00", "16:00")]);
    const plan = await buildPlan(input);
    expect(plan.lifeDefense?.condition).toEqual({ factor: 1, basis: [], missing, selfReported: false });
    expect(plan.lifeDefense?.deferredHeavyTaskIds).toEqual([]);
    expect(plan.lifeDefense?.protectedToday).toEqual([{ kind: "sleep", start: plan.latestBedtime, end: plan.wakeTomorrow }]);
    const original = await buildPlan({ ...input, protection: undefined });
    expect(plan.slots).toEqual(original.slots);
    expect(plan.deadlineAllocations).toEqual(original.deadlineAllocations);
  });

  it("L8 preserves both leisure intervals and the sleep window across midnight", async () => {
    const plan = await buildPlan(student({
      now: at(2, "20:00"), profile: { ...student().profile, fixedWakeMinute: 570 }, events: [], sleep: [],
      tasks: [{ id: "report", title: "レポート", remainingActions: 4 }], protection: { leisureMinutes: 60, bufferRatio: 0 },
      futureAvailability: { knownThrough: at(3, "00:00"), intervals: [] },
    }));
    expect(plan.latestBedtime).toBe(at(3, "01:45"));
    expect(plan.wakeTomorrow).toBe(at(3, "09:30"));
    expect(plan.anchors.find(anchor => anchor.kind === "dinner")?.at).toBe(at(2, "22:45"));
    expect(plan.anchors.find(anchor => anchor.kind === "bath")?.at).toBe(at(2, "23:45"));
    expect(plan.lifeDefense?.protectedToday).toEqual([
      { kind: "leisure", ...range(2, "22:15", "22:45") },
      { kind: "leisure", ...range(3, "00:15", "00:45") },
      { kind: "sleep", start: plan.latestBedtime, end: plan.wakeTomorrow },
    ]);
    const work = selectedWork(plan);
    expect(work.length).toBeGreaterThan(0);
    for (const slot of work) expect(Date.parse(slot.end)).toBeLessThanOrEqual(Date.parse(at(2, "22:15")));
  });

  it("L9 keeps the user's moved hour even when an hour of leisure was requested", async () => {
    const input = afternoon({
      tasks: [{ id: "report", title: "レポート", remainingActions: 4, dueAt: todayDue }],
      protection: { leisureMinutes: 60, bufferRatio: 0 },
    });
    const work = { taskId: "report", ...range(2, "15:00", "16:00") };
    const moved: RhythmInput = { ...input, adjustments: [{ ...work, targetId: "accepted", kind: "task", action: "move",
      originalStart: at(2, "13:00"), originalEnd: at(2, "14:00") }] };
    expect(futureWorkday(moved).reserved).toEqual([work]);
    const plan = await buildPlan(moved);
    expect(plan.slots.find(slot => slot.targetId === "accepted")).toMatchObject({
      ...range(2, "15:00", "16:00"), chosen: { choice: "task", ...work },
    });
  });

  it("L10 uses the published shortage total for L3 through L7 and reports a shortage whenever the ratio exceeds one", async () => {
    for (const [id, input, expectedShortage] of [
      ["L3", dueToday(0), 0], ["L4", dueToday(60), 2], ["L5", twoTasks(), 0],
      ["L6", twoTasks(todayDue), 3], ["L7", twoTasks(fridayDue, false), 0],
    ] as const) {
      const plan = await buildPlan(input);
      const load = plan.lifeDefense!.load;
      expect(load.shortageActions, id).toBe(expectedShortage);
      expect(plan.deadlineAllocations!.reduce((sum, row) => sum + row.unplacedActions, 0), id).toBe(load.shortageActions);
      if (load.ratio !== null && load.ratio > 1) expect(load.shortageActions, id).toBeGreaterThan(0);
    }
  });

  it("L10 keeps the available capacity but uses the published shortage when the chooser selects a walk", async () => {
    const plan = await buildPlan(dueToday(0), {
      choose: async ({ slots }) => slots.map(slot => ({ slotId: slot.id, choice: "walk" })),
    });
    expect(plan.deadlineAllocations).toMatchObject([{ taskId: "report", todayActions: 0, unplacedActions: 2 }]);
    expect(plan.lifeDefense?.load).toMatchObject({ level: "overload", ratio: 1, shortageActions: 2 });
  });

  it("L11 leaves the future deadline unassessed when the calendar horizon is unknown", async () => {
    const input = afternoon({
      tasks: [{ id: "report", title: "レポート", remainingActions: 2, dueAt: fridayDue }],
      protection: noReserve, futureAvailability: undefined,
    });
    const plan = await buildPlan(input);
    expect(plan.lifeDefense?.load.level).toBe("not_assessed");
    expect(plan.lifeDefense?.butching).toEqual([]);
  });
});
