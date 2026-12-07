import { describe, expect, it } from "vitest";
import { capacityFor, isHeavyDeferred, isHeavyPromoted, orderForCondition, placeBlocks, type PendingStep, type PlacementLevel } from "../src/index.js";

const now = Date.parse("2026-12-07T09:00:00+09:00");
const hour = 3_600_000;

describe("capacityFor", () => {
  it.each([
    { level: "low", score: 0, blocks: 6, minutes: 150, rest: 10, cadence: 2, longRest: 20, heavy: "later" },
    { level: "steady", score: 60, blocks: 10, minutes: 250, rest: 5, cadence: 4, longRest: 15, heavy: "unchanged" },
    { level: "good", score: 88, blocks: 12, minutes: 300, rest: 5, cadence: 4, longRest: 15, heavy: "earlier" },
  ] as const)("uses the existing focus and rest limits for $level", ({ level, score, blocks, minutes, rest, cadence, longRest, heavy }) => {
    expect(capacityFor(level, score)).toEqual({
      level, blockMinutes: 25, maxFocusBlocks: blocks, maxFocusMinutes: minutes, breakMinutes: rest,
      longBreakEvery: cadence, longBreakMinutes: longRest, heavyPlacement: heavy,
    });
  });

  it.each([
    { level: "low", score: null }, { level: "good", score: undefined },
    { level: null, score: 85 }, { level: undefined, score: 0 }, { level: null, score: null },
  ] as const)("falls back to steady for level=$level and score=$score", ({ level, score }) => {
    expect(capacityFor(level, score)).toEqual(capacityFor("steady", 60));
  });
});

const tasks = [
  { id: "heavy-b", load: "heavy", dueAt: now + 60 * hour },
  { id: "undated", load: "normal", dueAt: null },
  { id: "light", load: "light", dueAt: now + 72 * hour },
  { id: "heavy-a", load: "heavy", dueAt: now + 60 * hour },
  { id: "normal", load: "normal", dueAt: now + 59 * hour },
] as const;
const steadyOrder = ["normal", "heavy-b", "heavy-a", "light", "undated"];

function step(id: string, load: PendingStep["load"], minutes = 25): PendingStep {
  return { taskId: id, stepId: id, taskTitle: id, stepTitle: "", minutes, load, dueAt: null, todayBudgetMinutes: minutes };
}

describe("placeBlocks", () => {
  const noon = now + 3 * hour;
  const afternoon = { start: noon, end: noon + 4 * hour };
  const steps = [step("normal", "normal"), step("heavy-1", "heavy"), step("light", "light"), step("heavy-2", "heavy")];

  it.each([
    { morningMinutes: 0, ids: ["normal", "heavy-1", "light", "heavy-2"], reason: undefined },
    { morningMinutes: 25, ids: ["heavy-1", "normal", "light", "heavy-2"], reason: "good_heavy_morning" },
  ])("keeps the usual order after $morningMinutes available morning minutes on a good day", ({ morningMinutes, ids, reason }) => {
    const morning = morningMinutes > 0 ? [{ start: now, end: now + morningMinutes * 60_000 }] : [];
    const plan = placeBlocks({ steps, windows: [...morning, afternoon], now, noon, capacity: capacityFor("good", 80) });
    expect(plan.blocks.filter(block => block.kind === "focus").map(block => block.stepId)).toEqual(ids);
    expect(plan.reasonKey).toBe(reason);
  });

  it("enforces the minute budget even when another block would fit in the calendar", () => {
    const plan = placeBlocks({
      steps: [step("first", "normal", 25), step("second", "normal", 20), step("short", "light", 15)],
      windows: [afternoon], now, noon, capacity: { ...capacityFor("steady", 65), maxFocusMinutes: 40 },
    });
    expect(plan.blocks.filter(block => block.kind === "focus").map(block => block.stepId)).toEqual(["first", "short"]);
  });
});

describe("orderForCondition", () => {
  it.each([
    { level: "low", score: 30, expected: ["light", "normal", "undated", "heavy-b", "heavy-a"] },
    { level: "good", score: 80, expected: ["heavy-b", "heavy-a", "normal", "light", "undated"] },
    { level: "steady", score: 65, expected: steadyOrder },
    { level: "good", score: null, expected: steadyOrder },
    { level: null, score: 35, expected: steadyOrder },
  ] satisfies { level: PlacementLevel | null; score: number | null; expected: string[] }[])(
    "orders by load and deadline with level=$level and score=$score", ({ level, score, expected }) => {
      const capacity = capacityFor(level, score);
      const original = [...tasks];
      const result = orderForCondition(tasks, capacity, now);
      expect(result.map(task => task.id)).toEqual(expected);
      expect(orderForCondition(tasks, capacity, now)).toEqual(result);
      expect(tasks).toEqual(original);
    },
  );

  it.each(["low", "steady", "good"] as const)("keeps near deadlines first in deadline order on a %s day", level => {
    const near = [
      { id: "boundary", load: "heavy", dueAt: now + 48 * hour },
      { id: "sooner", load: "light", dueAt: now + hour },
      { id: "past", load: "heavy", dueAt: now - hour },
    ] as const;
    const ordered = orderForCondition([...tasks, ...near], capacityFor(level, 60), now);
    expect(ordered.slice(0, 3).map(task => task.id)).toEqual(["past", "sooner", "boundary"]);
  });

  it.each([
    { dueAt: now - hour, deferred: false }, { dueAt: now + 48 * hour, deferred: false },
    { dueAt: now + 48 * hour + 1, deferred: true }, { dueAt: null, deferred: true },
  ])("defers nonurgent heavy work on a low day (dueAt=$dueAt)", ({ dueAt, deferred }) => {
    expect(isHeavyDeferred({ dueAt, load: "heavy" }, capacityFor("low", 30), now)).toBe(deferred);
  });

  it.each([
    { level: "good", load: "heavy", dueAt: now + 48 * hour, promoted: false },
    { level: "good", load: "heavy", dueAt: now + 48 * hour + 1, promoted: true },
    { level: "good", load: "normal", dueAt: null, promoted: false },
    { level: "low", load: "light", dueAt: null, promoted: false },
  ] as const)("identifies heavy work prioritized by condition for $level/$load/$dueAt", ({ level, load, dueAt, promoted }) => {
    expect(isHeavyPromoted({ load, dueAt }, capacityFor(level, 73), now)).toBe(promoted);
  });
});
