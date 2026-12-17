import { describe, expect, it, vi } from "vitest";
import type { Interval } from "../src/day.js";
import { deferHeavyToday, protectFree } from "../src/protection.js";
import { parse } from "../src/time.js";

const at = (time: string) => parse(`2026-11-02T${time}:00+09:00`);
const interval = (start: string, end: string): Interval => [at(start), at(end)];
const freeDay = () => [interval("09:00", "12:00"), interval("13:00", "18:00"), interval("19:00", "21:00")];
const midnight = at("00:00");
const policy = { leisureMinutes: 60, bufferRatio: 0.1 };
const leisureOnly = { leisureMinutes: 60, bufferRatio: 0 };

describe("protectFree", () => {
  it("P1 reserves the last hour for leisure and the short evening remainder for margin", () => {
    const free = freeDay();
    expect(protectFree(free, policy, 1, midnight)).toEqual({
      work: [interval("09:00", "12:00"), interval("13:00", "18:00")], workMinutes: 480,
      leisure: [interval("20:00", "21:00")], margin: [interval("19:00", "20:00")],
    });
    expect(free).toEqual(freeDay());
  });

  it("P2 rounds the reduced afternoon work end down to 16:25", () => {
    expect(protectFree(freeDay(), policy, 0.8, midnight)).toEqual({
      work: [interval("09:00", "12:00"), interval("13:00", "16:25")], workMinutes: 385,
      leisure: [interval("20:00", "21:00")], margin: [interval("16:25", "18:00"), interval("19:00", "20:00")],
    });
  });

  it("P3 uses all 40 available minutes for leisure", () => {
    expect(protectFree([interval("20:00", "20:40")], policy, 1, midnight)).toEqual({
      work: [], workMinutes: 0, leisure: [interval("20:00", "20:40")], margin: [],
    });
  });

  it("P4 集中1枠が入る25分を残し、20分の端数は余白にする", () => {
    expect(protectFree([interval("18:00", "19:20")], leisureOnly, 1, midnight)).toEqual({
      work: [], workMinutes: 0, leisure: [interval("18:20", "19:20")], margin: [interval("18:00", "18:20")],
    });
    expect(protectFree([interval("18:00", "19:25")], leisureOnly, 1, midnight)).toEqual({
      work: [interval("18:00", "18:25")], workMinutes: 25, leisure: [interval("18:25", "19:25")], margin: [],
    });
  });

  it("P5 puts a 15-minute remainder in margin", () => {
    expect(protectFree([interval("18:00", "19:15")], leisureOnly, 1, midnight)).toEqual({
      work: [], workMinutes: 0, leisure: [interval("18:15", "19:15")], margin: [interval("18:00", "18:15")],
    });
  });

  it("P6 displays work from 13:00 and counts available minutes from 15:05", () => {
    expect(protectFree([interval("13:00", "18:00")], leisureOnly, 1, at("15:02"))).toEqual({
      work: [interval("13:00", "17:00")], workMinutes: 115, leisure: [interval("17:00", "18:00")], margin: [],
    });
  });

  it("P7 retains the displayed interval when only ten minutes remain", () => {
    expect(protectFree([interval("13:00", "15:10")], policy, 1, at("15:00"))).toEqual({
      work: [interval("13:00", "15:10")], workMinutes: 0, leisure: [], margin: [],
    });
  });

  it("P8 preserves the gap between two 30-minute leisure intervals", () => {
    const free = [interval("17:00", "17:30"), interval("20:30", "21:00")];
    expect(protectFree(free, policy, 1, midnight)).toEqual({
      work: [], workMinutes: 0, leisure: [interval("17:00", "17:30"), interval("20:30", "21:00")], margin: [],
    });
  });

  it("P8 merges touching parts of each kind in chronological order", () => {
    const free = [
      interval("13:00", "16:00"), interval("16:00", "16:30"), interval("16:30", "17:00"), interval("17:00", "17:30"),
    ];
    expect(protectFree(free, { leisureMinutes: 45, bufferRatio: 0.5 }, 1, at("15:30"))).toEqual({
      work: [interval("13:00", "16:00")], workMinutes: 30,
      margin: [interval("16:00", "16:45")], leisure: [interval("16:45", "17:30")],
    });
  });

  it("P9 keeps all 600 minutes at full capacity with no leisure or buffer", () => {
    expect(protectFree(freeDay(), { leisureMinutes: 0, bufferRatio: 0 }, 1, midnight)).toEqual({
      work: freeDay(), workMinutes: 600, leisure: [], margin: [],
    });
  });
});

const heavyA = { id: "a", dueAt: "2026-11-03T12:00:00+09:00", load: 4 };
const heavyB = { id: "b", dueAt: "2026-11-04T12:00:00+09:00", load: 5 };

describe("deferHeavyToday", () => {
  it.each([
    { name: "H1", factor: 0.85, task: heavyB },
    { name: "H2", factor: 0.8, task: { id: "c", load: 3 } },
  ])("$name runs the original allocation exactly once", ({ factor, task }) => {
    const tasks = [task];
    const forecast = { allocations: [{ taskId: task.id, unplacedActions: 1 }] };
    const run = vi.fn(() => forecast);
    expect(deferHeavyToday(tasks, factor, run)).toEqual({ tasks: [task], forecast, deferred: [] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(tasks);
  });

  it("H3 defers a then b in deadline order without changing the input", () => {
    const tasks = [heavyB, heavyA];
    const run = vi.fn((today: typeof tasks) => ({
      allocations: [{ taskId: "a", unplacedActions: 0 }, { taskId: "b", unplacedActions: 0 }],
      today: today.map(task => task.id),
    }));
    const result = deferHeavyToday(tasks, 0.8, run);
    expect(result).toEqual({
      tasks: [], deferred: ["a", "b"], forecast: {
        allocations: [{ taskId: "a", unplacedActions: 0 }, { taskId: "b", unplacedActions: 0 }], today: [],
      },
    });
    expect(run.mock.calls.map(([today]) => today.map(task => task.id))).toEqual([["b", "a"], ["b"], []]);
    expect(tasks).toEqual([heavyB, heavyA]);
  });

  it("H4 keeps b when its shortage increases from the last accepted forecast", () => {
    const tasks = [heavyA, heavyB];
    const forecast = (a: number, b: number) => ({
      allocations: [{ taskId: "a", unplacedActions: a }, { taskId: "b", unplacedActions: b }],
    });
    const result = deferHeavyToday(tasks, 0.8, today => {
      if (today.some(task => task.id === "a")) return forecast(2, 3);
      if (today.some(task => task.id === "b")) return forecast(2, 1);
      return { allocations: [{ taskId: "b", unplacedActions: 2 }, { taskId: "a", unplacedActions: 2 }] };
    });
    expect(result).toEqual({ tasks: [heavyB], deferred: ["a"], forecast: forecast(2, 1) });
  });

  it("H5 without a forecast defers every heavy task by deadline, then id, with undated tasks last", () => {
    const tiedB = { ...heavyB, dueAt: "2026-11-03T03:00:00Z" };
    const unrated = { id: "unrated" };
    const tasks = [{ id: "2", load: 4 }, tiedB, { id: "1", load: 5 }, heavyA, unrated];
    expect(deferHeavyToday(tasks, 0.8, () => undefined)).toEqual({
      tasks: [unrated], forecast: undefined, deferred: ["a", "b", "1", "2"],
    });
  });
});
