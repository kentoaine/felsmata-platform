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
const task = (id: string, remainingMinutes: number, dueAt = fridayDue): TaskItem => ({
  id, title: id, remainingMinutes, dueAt,
});

function forecast(tasks: TaskItem[], intervals: { start: string; end: string }[],
  reserved: { taskId: string; start: string; end: string }[] = []) {
  const input = student({ now, tasks, futureAvailability: { knownThrough, intervals, reserved } });
  const { capacity, held, allocations } = allocateDeadlines(input, [], parse(at(3, "00:00")), [], tasks);
  return { now: parse(now), knownThrough: parse(knownThrough), tasks, capacity, held, allocations };
}

describe("assessLoad", () => {
  it.each([
    { id: "O1", remaining: 150, end: "15:45", available: 180, ratio: 0.83, level: "ok", shortage: 0, shortIds: [] },
    { id: "O2", remaining: 150, end: "15:40", available: 160, ratio: 0.94, level: "tight", shortage: 0, shortIds: [] },
    { id: "O3", remaining: 160, end: "15:40", available: 160, ratio: 1, level: "tight", shortage: 0, shortIds: [] },
    { id: "O4", remaining: 170, end: "15:40", available: 160, ratio: 1.06, level: "overload", shortage: 10, shortIds: ["r"] },
  ])("$id assesses $remaining minutes against $available before Friday's deadline", row => {
    const checkpoint = { dueAt: fridayDue, taskIds: ["r"], requiredMinutes: row.remaining,
      availableMinutes: row.available, ratio: row.ratio };
    expect(assessLoad(forecast([task("r", row.remaining)], afternoons(row.end)))).toEqual({
      level: row.level, ratio: row.ratio, critical: checkpoint, checkpoints: [checkpoint],
      shortageMinutes: row.shortage, shortTaskIds: row.shortIds, unassessedTaskIds: [], overdueTaskIds: [],
    });
  });

  it("O4 uses the published shortage when the selected plan leaves today's forecast time unused", () => {
    const tasks = [task("r", 30, at(2, "17:00"))];
    const input = student({ now, tasks, futureAvailability: { knownThrough, intervals: [] } });
    const nextWake = parse(at(3, "08:00"));
    const { capacity, held } = allocateDeadlines(input, [[parse(at(2, "15:00")), parse(at(2, "16:00"))]], nextWake, [], tasks);
    const { allocations } = allocateDeadlines(input, [], nextWake, [], tasks, []);
    expect(assessLoad({ now: parse(now), knownThrough: parse(knownThrough), tasks, capacity, held, allocations }))
      .toMatchObject({ level: "overload", ratio: 0.5, shortageMinutes: 30, shortTaskIds: ["r"] });
  });

  it("O5 counts each interval only up to the checkpoint and selects the earliest bottleneck", () => {
    const earlyDue = at(3, "15:20");
    const load = assessLoad(forecast([task("b", 60), task("a", 30, earlyDue)], afternoons("15:45")));
    expect(load.checkpoints).toMatchObject([
      { dueAt: earlyDue, requiredMinutes: 30, availableMinutes: 20, ratio: 1.5 },
      { dueAt: fridayDue, requiredMinutes: 90, availableMinutes: 180, ratio: 0.5 },
    ]);
    expect(load.critical).toEqual({ dueAt: earlyDue, taskIds: ["a"], requiredMinutes: 30, availableMinutes: 20, ratio: 1.5 });
    expect(load.ratio).toBe(1.5);
  });

  it("O5 picks the earlier deadline for equal ratios and orders tasks with a shared deadline by id", () => {
    const earlyDue = at(3, "15:20");
    const tasks = [task("z", 10, earlyDue), task("next", 25, at(3, "15:45")), task("a", 10, earlyDue)];
    const checkpoint = { dueAt: earlyDue, taskIds: ["a", "z"], requiredMinutes: 20, availableMinutes: 20, ratio: 1 };
    for (const order of [tasks, [...tasks].reverse()]) {
      const load = assessLoad(forecast(order, afternoons("15:45")));
      expect(load.checkpoints).toHaveLength(2);
      expect(load.critical).toEqual(checkpoint);
    }
  });

  it("O6 reports an overload with a null ratio when no time is available", () => {
    expect(assessLoad(forecast([task("r", 30)], []))).toMatchObject({
      ratio: null, level: "overload", shortageMinutes: 30, shortTaskIds: ["r"],
      checkpoints: [{ requiredMinutes: 30, availableMinutes: 0, ratio: null }],
    });
  });

  it("O7 reports a past deadline separately and excludes its unplaced minutes", () => {
    expect(assessLoad(forecast([task("past", 30, at(2, "12:00"))], []))).toMatchObject({
      level: "ok", overdueTaskIds: ["past"], checkpoints: [], shortageMinutes: 0, shortTaskIds: [],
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
      level: "not_assessed", unassessedTaskIds: ["later"], checkpoints: [], shortageMinutes: 0,
    });
  });

  it("O9 leaves a future deadline unassessed when allocations are unavailable", () => {
    const input = forecast([task("r", 150)], afternoons("15:45"));
    expect(assessLoad({ ...input, allocations: undefined })).toMatchObject({
      level: "not_assessed", unassessedTaskIds: ["r"], checkpoints: [],
    });
  });

  it("O10 returns ok with no critical checkpoint for an undated task", () => {
    const tasks = [{ id: "undated", title: "undated", remainingMinutes: 30 }];
    expect(assessLoad(forecast(tasks, afternoons("15:45")))).toEqual({
      level: "ok", ratio: null, critical: null, checkpoints: [], shortageMinutes: 0,
      shortTaskIds: [], unassessedTaskIds: [], overdueTaskIds: [],
    });
  });

  it("O11 counts the 30 held minutes once in addition to the 40 free minutes", () => {
    const morning = range(3, "10:00", "10:30");
    const afternoon = range(3, "15:00", "15:40");
    const input = forecast([task("r", 60, at(3, "17:00"))], [morning, afternoon], [{ taskId: "r", ...morning }]);
    expect(input.capacity).toEqual([{ date: "2026-11-03", start: parse(afternoon.start), end: parse(afternoon.end) }]);
    expect(input.held).toEqual([{ date: "2026-11-03", taskId: "r", start: parse(morning.start), end: parse(morning.end) }]);
    expect(assessLoad(input).checkpoints).toMatchObject([{ requiredMinutes: 60, availableMinutes: 70 }]);
  });

  it("O11 ignores retransmitted reservations and credits each task's held time at its deadline", () => {
    const morning = { taskId: "r", ...range(3, "10:00", "10:30") };
    const later = { taskId: "later", ...range(3, "10:30", "10:45") };
    const tasks = [task("later", 15), task("r", 60, at(3, "17:00"))];
    const input = forecast(tasks, [range(3, "15:00", "15:40")], [morning, later, morning]);
    expect(assessLoad(input).checkpoints).toMatchObject([
      { dueAt: at(3, "17:00"), availableMinutes: 70 },
      { dueAt: fridayDue, availableMinutes: 85 },
    ]);
  });

  it.each([
    { remaining: 84, ratio: 0.84, level: "ok" },
    { remaining: 85, ratio: 0.85, level: "tight" },
  ])("O12 rates $remaining of 100 minutes as $level", ({ remaining, ratio, level }) => {
    expect(assessLoad(forecast([task("r", remaining)], afternoons("15:25")))).toMatchObject({
      level, ratio, checkpoints: [{ requiredMinutes: remaining, availableMinutes: 100, ratio }],
    });
  });

  it("O12 keeps the level ok when only the displayed ratio rounds up to 0.85", () => {
    expect(assessLoad(forecast([task("r", 112)], afternoons("15:33")))).toMatchObject({
      level: "ok", ratio: 0.85, checkpoints: [{ requiredMinutes: 112, availableMinutes: 132, ratio: 0.85 }],
    });
  });

  it("O12 compares the rounded-up demand against the full time up to the deadline", () => {
    const dueAt = "2026-11-03T16:40:30+09:00";
    const input = forecast([task("r", 84.1, dueAt)], [range(3, "15:00", "17:00")]);
    expect(assessLoad(input)).toMatchObject({
      level: "ok", checkpoints: [{ requiredMinutes: 85, availableMinutes: 100.5, ratio: 0.85 }],
    });
  });
});
