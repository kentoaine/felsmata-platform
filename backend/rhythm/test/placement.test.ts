import { describe, expect, it } from "vitest";
import { allocateDeadlines } from "../src/deadlines.js";
import type { Interval } from "../src/day.js";
import { buildPlan, futureWorkday, planAdjustmentConflicts, type RhythmInput, type SlotChooser, type TaskItem } from "../src/index.js";
import { student } from "./fixtures.js";

const at = (time: string, day = "02") => `2026-11-${day}T${time}:00+09:00`;
const range = (start: string, end: string, day?: string) => ({ start: at(start, day), end: at(end, day) });
const interval = (start: string, end: string): Interval => [Date.parse(at(start)), Date.parse(at(end))];
const task = (id: string, fields: Partial<TaskItem> = {}): TaskItem => ({ id, title: id, remainingMinutes: 20, dueAt: at("18:00"), ...fields });
const context = (tasks: TaskItem[], overrides: Partial<RhythmInput> = {}) => student({
  tasks, now: at("13:00"), events: [], sleep: [],
  futureAvailability: { knownThrough: at("18:00", "03"), intervals: [] }, ...overrides,
});
const allocate = (input: RhythmInput, windows = [interval("13:00", "15:00")]) =>
  allocateDeadlines(input, windows, Date.parse(at("08:00", "03")), [], input.tasks);

describe("task placement constraints", () => {
  it("finishes undated and later-due prerequisites before admitting the more urgent dependent", () => {
    const input = context([task("final", { dueAt: at("14:00"), prerequisiteTaskIds: ["draft"] }),
      task("data", { dueAt: undefined }), task("draft", { prerequisiteTaskIds: ["data"] })]);
    const plan = allocate(input);
    expect(plan.todayWork).toEqual(["data", "draft", "final"].map((taskId, i) => ({
      taskId, start: Date.parse(at("13:00")) + i * 1_200_000, end: Date.parse(at("13:00")) + (i + 1) * 1_200_000,
    })));
    expect(plan.allocations.map(a => a.unplacedMinutes)).toEqual([0, 0]);
    expect(allocate({ ...input, tasks: [...input.tasks].reverse() })).toEqual(plan);
  });

  it("blocks cycles, missing prerequisites and unfinished prerequisites, while accepting confirmed completions", () => {
    const input = context([task("a", { prerequisiteTaskIds: ["b"] }), task("b", { prerequisiteTaskIds: ["a"] }),
      task("missing", { prerequisiteTaskIds: ["unknown"] }), task("partial", { remainingMinutes: 200 }),
      task("wait", { prerequisiteTaskIds: ["partial"] }), task("ready", { prerequisiteTaskIds: ["closed"], priority: 1 }),
      task("closed", { remainingMinutes: 0 }), task("waiting", { waitingOnOthers: true }),
      task("waitChain", { prerequisiteTaskIds: ["waiting"] })]);
    expect(allocate(input).todayWork.map(work => work.taskId)).toEqual(["ready", "partial"]);
  });

  it("publishes no dependent after a chooser drops its prerequisite, including without a future snapshot", async () => {
    const input = context([task("first"), task("second", { prerequisiteTaskIds: ["first"] })], { futureAvailability: undefined });
    const regular = await buildPlan(input);
    expect(regular.slots.flatMap(s => s.chosen?.taskId ?? [])).toEqual(["first", "second"]);
    const chooser: SlotChooser = { choose: ({ slots }) => Promise.resolve(slots.map(s => ({
      slotId: s.id, choice: s.candidates.some(c => c.title.startsWith("first")) ? "walk" : "task",
    }))) };
    const plan = await buildPlan(input, chooser);
    expect(plan.slots.some(s => s.candidates.some(c => c.taskId === "second"))).toBe(false);
    expect(plan.slots.some(s => s.chosen?.taskId)).toBe(false);
  });

  it("intersects required place and equipment with available work minutes, across dates and missing observations", async () => {
    const input = context([task("lab", { remainingMinutes: 90, dueAt: at("10:00", "03"),
      location: "lab", equipment: ["scope"] })], {
      resources: [{ ...range("13:00", "14:00"), location: "home", equipment: ["scope"] },
        { ...range("14:00", "15:00"), location: "lab" },
        { ...range("15:20", "15:50"), location: "lab", equipment: ["scope"] },
        { ...range("09:40", "10:20", "03"), location: "lab", equipment: ["scope"] }],
      futureAvailability: { knownThrough: at("18:00", "03"), intervals: [range("09:00", "11:00", "03")] },
    });
    const plan = await buildPlan(input);
    expect(plan.deadlineAllocations?.[0]).toMatchObject({ todayMinutes: 30, unplacedMinutes: 40,
      days: [{ date: input.date, minutes: 30 }, { date: "2026-11-03", minutes: 20 }] });
    expect(plan.slots.filter(s => s.chosen?.taskId).map(s => [s.chosen?.start, s.chosen?.end]))
      .toEqual([[at("15:20"), at("15:50")]]);
    const unknown = await buildPlan({ ...input, resources: undefined });
    expect(unknown.deadlineAllocations?.[0]?.unplacedMinutes).toBe(90);
    expect(unknown.slots.some(s => s.candidates.some(c => c.taskId))).toBe(false);
  });

  it("reports blocked dated work as unplaced demand", async () => {
    const tasks = [task("wait", { waitingOnOthers: true }), task("missing", { prerequisiteTaskIds: ["unknown"] }),
      task("a", { prerequisiteTaskIds: ["b"] }), task("b", { prerequisiteTaskIds: ["a"] })];
    const plan = await buildPlan(context(tasks));
    expect((await buildPlan(context([...tasks].reverse()))).deadlineAllocations).toEqual(plan.deadlineAllocations);
    expect(plan.deadlineAllocations?.map(row => [row.taskId, row.todayMinutes, row.days, row.unplacedMinutes]))
      .toEqual([...tasks].sort((a, b) => a.id.localeCompare(b.id)).map(t => [t.id, 0, [], t.remainingMinutes]));
  });

  it("withdraws automatic fragments of an indivisible task when a chooser declines one side of its pin", async () => {
    const pin = { kind: "task" as const, action: "move" as const, targetId: "pin", taskId: "solo",
      originalStart: at("09:00"), originalEnd: at("09:20"), ...range("13:35", "13:55") };
    const input = context([task("solo", { remainingMinutes: 90, splittable: false })], { adjustments: [pin] });
    expect((await buildPlan(input)).deadlineAllocations?.[0]?.todayMinutes).toBe(90);
    const result = await buildPlan(input, { choose: ({ slots }) => Promise.resolve(slots.map(s => ({
      slotId: s.id, choice: s.start < pin.start ? "walk" : "task",
    }))) });
    expect(result.slots.filter(s => s.chosen?.taskId === "solo").map(s => s.targetId)).toEqual(["pin"]);
    expect(result.deadlineAllocations?.[0]).toMatchObject({ todayMinutes: 20, unplacedMinutes: 70 });
  });

  it("accepts a dependent pin after verified prerequisite pins and keeps an infeasible future move out of reservations", () => {
    const predecessor = task("first", { remainingMinutes: 90 }), successor = task("second", { prerequisiteTaskIds: ["first"] });
    const pin = { kind: "task" as const, action: "move" as const, targetId: "second-pin", taskId: successor.id,
      originalStart: at("15:00"), originalEnd: at("15:20"), ...range("13:10", "13:30") };
    const input = context([predecessor, successor]);
    expect(planAdjustmentConflicts(input, pin)).toBe(true);
    expect(futureWorkday({ ...input, adjustments: [pin] }).reserved).toEqual([]);
    const feasible = { ...pin, ...range("15:30", "15:50") };
    expect(planAdjustmentConflicts(input, feasible)).toBe(false);
    expect(futureWorkday({ ...input, adjustments: [feasible] }).reserved).toEqual([{ taskId: successor.id, ...range("15:30", "15:50") }]);
    const earlier = { ...pin, targetId: "first-pin", taskId: predecessor.id,
      originalStart: at("16:00"), originalEnd: at("17:30"), ...range("13:00", "14:30") };
    expect(planAdjustmentConflicts({ ...input, adjustments: [earlier] }, { ...pin, ...range("14:30", "14:50") })).toBe(false);
  });

  it("never credits an entire future pin from partial resource coverage", () => {
    const pin = { taskId: "lab", ...range("09:00", "09:30", "03") };
    const input = context([task("lab", { location: "lab", remainingMinutes: 30, dueAt: pin.end })], {
      resources: [{ location: "lab", ...range("09:10", "09:30", "03") }],
      futureAvailability: { knownThrough: pin.end, intervals: [pin], reserved: [pin] },
    });
    expect(allocate(input, []).allocations[0]).toMatchObject({ days: [], unplacedMinutes: 30 });
  });

  it("retains a dependent's reserved interval without credit when its predecessor cannot finish there first", async () => {
    const input = context([task("first", { remainingMinutes: 90, location: "lab" }),
      task("second", { prerequisiteTaskIds: ["first"] })], { adjustments: [{
      kind: "task", action: "move", targetId: "pin", taskId: "second", originalStart: at("14:00"),
      originalEnd: at("14:20"), ...range("15:00", "15:20"),
    }] });
    const plan = await buildPlan(input);
    expect(plan.slots.some(s => s.targetId === "pin" || s.chosen?.taskId === "second")).toBe(false);
    expect(plan.deadlineAllocations?.find(a => a.taskId === "second")?.unplacedMinutes).toBe(20);
    expect(plan.questions?.some(q => q.topic === "calendar")).toBe(true);
  });
});

describe("preferences between feasible placements", () => {
  it("inserts a different load between heavy tasks, or a gap when there is enough time", () => {
    const high = [task("a", { load: 5 }), task("b", { load: 4 })];
    expect(allocate(context([...high, task("c", { load: 2 })])).todayWork.map(w => w.taskId)).toEqual(["a", "c", "b"]);
    expect(allocate(context(high)).todayWork.map(w => w.start)).toEqual([Date.parse(at("13:00")), Date.parse(at("13:40"))]);
    const tight = allocate(context(high), [interval("13:00", "13:40")]);
    expect(tight.allocations.map(a => a.unplacedMinutes)).toEqual([0, 0]);
  });

  it("groups a shared project and preserves the earlier deadline when another project is urgent", () => {
    const tasks = [task("a", { projectId: "P" }), task("b", { projectId: "Q" }), task("c", { projectId: "P" })];
    expect(allocate(context(tasks)).todayWork.map(w => w.taskId)).toEqual(["a", "c", "b"]);
    expect(allocate(context([...tasks, task("z", { dueAt: at("13:20"), projectId: "Q" })])).todayWork[0]?.taskId).toBe("z");
  });

  it("never trades a per-task deadline shortage for fewer switches or an old placement", () => {
    for (let variant = 0; variant < 24; variant++) {
      const tasks = Array.from({ length: 5 }, (_, i) => task(String(i), {
        dueAt: at(["13:30", "14:00", "15:00"][(variant + i) % 3] ?? "15:00"),
        remainingMinutes: 10 + (variant * (i + 1) % 8) * 5, splittable: (variant + i) % 4 !== 0,
      }));
      const baseline = new Map(allocate(context(tasks)).allocations.map(a => [a.taskId, a.unplacedMinutes]));
      const preferred = allocate(context(tasks.map((t, i) => ({ ...t,
        load: i % 2 ? 1 : 5, projectId: i % 2 ? "X" : "Y",
      })), { previousWork: [{ taskId: String(variant % 5), ...range("13:50", "14:20") }] }));
      for (const row of preferred.allocations) expect(row.unplacedMinutes).toBeLessThanOrEqual(baseline.get(row.taskId) ?? 0);
      const sorted = [...preferred.todayWork].sort((a, b) => a.start - b.start);
      for (const [i, block] of sorted.entries()) {
        expect(block.start).toBeGreaterThanOrEqual(sorted[i - 1]?.end ?? Date.parse(at("13:00")));
        const due = tasks.find(t => t.id === block.taskId)?.dueAt;
        expect(block.end).toBeLessThanOrEqual(Date.parse(due ?? ""));
      }
    }
  });

  it("keeps a prior undated task at its proposed time without filling the rest of its gap", async () => {
    const input = context([task("open", { dueAt: undefined, remainingMinutes: 120 })], {
      now: at("13:00"), futureAvailability: undefined, events: [{
        id: "later", title: "予定", ...range("15:00", "23:59"), fixed: true, category: "personal",
      }],
    });
    const work = (plan: Awaited<ReturnType<typeof buildPlan>>) => plan.slots.flatMap(({ chosen }) =>
      chosen?.taskId ? [{ taskId: chosen.taskId, start: chosen.start, end: chosen.end }] : []);
    const first = work(await buildPlan(input));
    expect(first).toEqual([{ taskId: "open", ...range("13:00", "13:50") }]);
    expect(work(await buildPlan({ ...input, previousWork: first }))).toEqual(first);
    expect(work(await buildPlan({ ...input, now: at("12:55"), previousWork: first }))).toEqual(first);
  });

  it("preserves feasible published times after a minor calendar change and releases them when a deadline would suffer", () => {
    const prior = { taskId: "b", ...range("13:30", "13:50") };
    const work = context([task("a"), task("b")], { previousWork: [prior] });
    for (const start of ["13:00", "13:05"]) {
      const plan = allocate(work, [interval(start, "14:15")]);
      expect(plan.todayWork.find(w => w.taskId === "b")).toEqual({
        taskId: "b", start: Date.parse(prior.start), end: Date.parse(prior.end),
      });
    }
    const change = context([task("a", { dueAt: at("13:25"), remainingMinutes: 25 }), task("b")],
      { previousWork: [{ taskId: "b", ...range("13:00", "13:20") }] });
    expect(allocate(change).allocations.map(a => a.unplacedMinutes)).toEqual([0, 0]);
  });
});
