import { describe, expect, it } from "vitest";
import { allocateDeadlines } from "../src/deadlines.js";
import { assessLoad } from "../src/overload.js";
import { parse } from "../src/time.js";
import type { TaskItem } from "../src/types.js";
import { student } from "./fixtures.js";

const at = (day: number, clock: string) => `2026-11-${String(day).padStart(2, "0")}T${clock}:00+09:00`;
const range = (day: number, start: string, end: string) => ({ start: at(day, start), end: at(day, end) });
const afternoons = (end: string) => [3, 4, 5, 6].map(day => range(day, "15:00", end));
const now = at(2, "13:00");
const knownThrough = at(7, "00:00");
const fridayDue = at(6, "17:00");
const task = (id: string, remainingActions: number, dueAt = fridayDue): TaskItem => ({
  id, title: id, remainingActions, dueAt,
});

function forecast(tasks: TaskItem[], intervals: { start: string; end: string }[],
  reserved: { taskId: string; start: string; end: string }[] = []) {
  const input = student({ now, tasks, futureAvailability: { knownThrough, intervals, reserved } });
  const { capacity, held, allocations } = allocateDeadlines(input, [], parse(at(3, "00:00")), [], tasks);
  return { now: parse(now), knownThrough: parse(knownThrough), tasks, capacity, held, allocations };
}

describe("assessLoad", () => {
  it.each([
    { id: "O1", remaining: 5, end: "15:55", available: 8, ratio: 0.63, level: "ok", shortage: 0, shortIds: [] },
    { id: "O2", remaining: 7, end: "15:55", available: 8, ratio: 0.88, level: "tight", shortage: 0, shortIds: [] },
    { id: "O3", remaining: 4, end: "15:40", available: 4, ratio: 1, level: "tight", shortage: 0, shortIds: [] },
    { id: "O4", remaining: 5, end: "15:40", available: 4, ratio: 1.25, level: "overload", shortage: 1, shortIds: ["r"] },
  ])("$id assesses $remaining actions against $available before Friday's deadline", row => {
    const checkpoint = { dueAt: fridayDue, taskIds: ["r"], requiredActions: row.remaining,
      availableActions: row.available, ratio: row.ratio };
    expect(assessLoad(forecast([task("r", row.remaining)], afternoons(row.end)))).toEqual({
      level: row.level, ratio: row.ratio, critical: checkpoint, checkpoints: [checkpoint],
      shortageActions: row.shortage, shortTaskIds: row.shortIds, unassessedTaskIds: [], overdueTaskIds: [],
    });
  });

  it("O4 uses the published shortage when the selected plan leaves today's forecast time unused", () => {
    const tasks = [task("r", 1, at(2, "17:00"))];
    const input = student({ now, tasks, futureAvailability: { knownThrough, intervals: [] } });
    const nextWake = parse(at(3, "08:00"));
    const { capacity, held } = allocateDeadlines(input, [[parse(at(2, "15:00")), parse(at(2, "16:00"))]], nextWake, [], tasks);
    const { allocations } = allocateDeadlines(input, [], nextWake, [], tasks, []);
    expect(assessLoad({ now: parse(now), knownThrough: parse(knownThrough), tasks, capacity, held, allocations }))
      .toMatchObject({ level: "overload", ratio: 0.5, shortageActions: 1, shortTaskIds: ["r"] });
  });

  it("O5 counts each interval only up to the checkpoint and selects the earliest bottleneck", () => {
    const earlyDue = at(3, "15:55");
    const load = assessLoad(forecast([task("b", 1), task("a", 3, earlyDue)], afternoons("16:25")));
    expect(load.checkpoints).toMatchObject([
      { dueAt: earlyDue, requiredActions: 3, availableActions: 2, ratio: 1.5 },
      { dueAt: fridayDue, requiredActions: 4, availableActions: 12, ratio: 0.33 },
    ]);
    expect(load.critical).toEqual({ dueAt: earlyDue, taskIds: ["a"], requiredActions: 3, availableActions: 2, ratio: 1.5 });
    expect(load.ratio).toBe(1.5);
  });

  it("O5 picks the earlier deadline for equal ratios and orders tasks with a shared deadline by id", () => {
    const earlyDue = at(3, "15:55");
    const tasks = [task("z", 1, earlyDue), task("next", 1, at(3, "16:25")), task("a", 1, earlyDue)];
    const checkpoint = { dueAt: earlyDue, taskIds: ["a", "z"], requiredActions: 2, availableActions: 2, ratio: 1 };
    for (const order of [tasks, [...tasks].reverse()]) {
      const load = assessLoad(forecast(order, afternoons("16:25")));
      expect(load.checkpoints).toHaveLength(2);
      expect(load.critical).toEqual(checkpoint);
    }
  });

  it("O6 reports an overload with a null ratio when no time is available", () => {
    expect(assessLoad(forecast([task("r", 1)], []))).toMatchObject({
      ratio: null, level: "overload", shortageActions: 1, shortTaskIds: ["r"],
      checkpoints: [{ requiredActions: 1, availableActions: 0, ratio: null }],
    });
  });

  it("O7 reports a past deadline separately and excludes its unplaced minutes", () => {
    expect(assessLoad(forecast([task("past", 30, at(2, "12:00"))], []))).toMatchObject({
      level: "ok", overdueTaskIds: ["past"], checkpoints: [], shortageActions: 0, shortTaskIds: [],
    });
  });

  it.each([
    ["2026-12-11T12:00:00+09:00", []],
    ["2026-12-11T23:58:59+09:00", []],
    ["2026-12-11T23:59:00+09:00", ["team"]],
    ["2026-12-12T00:00:00+09:00", ["team"]],
  ] as const)("O7 assesses the imported December 11 deadline at %s", (instant, overdue) => {
    const load = assessLoad({
      now: parse(instant), knownThrough: parse("2026-12-12T00:00:00+09:00"),
      tasks: [task("team", 30, "2026-12-11T14:59:00Z")], capacity: [], held: [], allocations: [],
    });
    expect(load.overdueTaskIds).toEqual(overdue);
  });

  it("O8 leaves a deadline beyond knownThrough unassessed", () => {
    expect(assessLoad(forecast([task("later", 30, at(9, "17:00"))], []))).toMatchObject({
      level: "not_assessed", unassessedTaskIds: ["later"], checkpoints: [], shortageActions: 0,
    });
  });

  it("O9 leaves a future deadline unassessed when allocations are unavailable", () => {
    const input = forecast([task("r", 150)], afternoons("16:25"));
    expect(assessLoad({ ...input, allocations: undefined })).toMatchObject({
      level: "not_assessed", unassessedTaskIds: ["r"], checkpoints: [],
    });
  });

  it("O10 returns ok with no critical checkpoint for an undated task", () => {
    const tasks = [{ id: "undated", title: "undated", remainingActions: 30 }];
    expect(assessLoad(forecast(tasks, afternoons("16:25")))).toEqual({
      level: "ok", ratio: null, critical: null, checkpoints: [], shortageActions: 0,
      shortTaskIds: [], unassessedTaskIds: [], overdueTaskIds: [],
    });
  });

  it("O11 counts the reserved action once in addition to the free slot", () => {
    const morning = range(3, "10:00", "10:30");
    const afternoon = range(3, "15:00", "15:40");
    const input = forecast([task("r", 2, at(3, "17:00"))], [morning, afternoon], [{ taskId: "r", ...morning }]);
    expect(input.capacity).toEqual([{ date: "2026-11-03", start: parse(afternoon.start), end: parse(at(3, "15:25")) }]);
    expect(input.held).toEqual([{ date: "2026-11-03", taskId: "r", start: parse(morning.start), end: parse(morning.end) }]);
    expect(assessLoad(input).checkpoints).toMatchObject([{ requiredActions: 2, availableActions: 2 }]);
  });

  it("O11 ignores retransmitted reservations and credits each task's held time at its deadline", () => {
    const morning = { taskId: "r", ...range(3, "10:00", "10:30") };
    const later = { taskId: "later", ...range(3, "10:35", "11:00") };
    const tasks = [task("later", 1), task("r", 2, at(3, "17:00"))];
    const input = forecast(tasks, [range(3, "15:00", "15:40")], [morning, later, morning]);
    expect(assessLoad(input).checkpoints).toMatchObject([
      { dueAt: at(3, "17:00"), availableActions: 2 },
      { dueAt: fridayDue, availableActions: 3 },
    ]);
  });

  it.each([
    { remaining: 16, ratio: 0.8, level: "ok" },
    { remaining: 17, ratio: 0.85, level: "tight" },
  ])("O12 rates $remaining of 20 slots as $level", ({ remaining, ratio, level }) => {
    expect(assessLoad(forecast([task("r", remaining)], [3, 4, 5, 6].map(day => range(day, "14:00", "16:35"))))).toMatchObject({
      level, ratio, checkpoints: [{ requiredActions: remaining, availableActions: 20, ratio }],
    });
  });

  it("O12 keeps the level ok when only the displayed ratio rounds up to 0.85", () => {
    const free = [...afternoons("18:35").slice(0, 3), range(6, "13:00", "15:35")];
    expect(assessLoad(forecast([task("r", 22)], free))).toMatchObject({
      level: "ok", ratio: 0.85, checkpoints: [{ requiredActions: 22, availableActions: 26, ratio: 0.85 }],
    });
  });

  it("O12 excludes a partial slot ending half a minute after the deadline", () => {
    const dueAt = "2026-11-03T16:24:30+09:00";
    const input = forecast([task("r", 3, dueAt)], [range(3, "15:00", "17:00")]);
    expect(assessLoad(input)).toMatchObject({
      level: "overload", checkpoints: [{ requiredActions: 3, availableActions: 2, ratio: 1.5 }],
    });
  });
});
