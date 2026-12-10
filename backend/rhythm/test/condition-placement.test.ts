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

describe("capacityFor の eased", () => {
  const easedRest = { breakMinutes: 10, longBreakEvery: 2, longBreakMinutes: 20 };

  it.each(["low", "steady", "good"] as const)("段階が %s でも集中を最大4回にし、休憩を長めにする", (level) => {
    expect(capacityFor(level, 60, {}, { eased: true })).toMatchObject({ maxFocusBlocks: Math.min(4, capacityFor(level, 60).maxFocusBlocks), maxFocusMinutes: 100, ...easedRest });
  });

  it("今日の点数が無い日にも効く", () => {
    expect(capacityFor(null, null, {}, { eased: true })).toMatchObject({ level: "steady", maxFocusBlocks: 4, ...easedRest });
  });

  it("eased でないとき、または false のときは今のまま", () => {
    for (const options of [undefined, {}, { eased: false }]) {
      expect(capacityFor("good", 88, { sleep: "mid" }, options)).toEqual(capacityFor("good", 88, { sleep: "mid" }));
    }
  });

  it("重い作業の位置は動かさず、寝不足の判定も作らない", () => {
    expect(capacityFor("steady", 60, {}, { eased: true }).heavyPlacement).toBe("unchanged");
    expect(capacityFor("good", 88, {}, { eased: true }).heavyPlacement).toBe("earlier");
    expect(capacityFor("steady", 60, {}, { eased: true })).not.toHaveProperty("shortSleep");
    expect(capacityFor("steady", 60, { sleep: "low" }, { eased: true })).toMatchObject({ shortSleep: true, heavyPlacement: "later" });
  });

  it("予定が詰まった日は、すでに低い方の上限を保つ", () => {
    expect(capacityFor("low", 10, { schedule: "low" }, { eased: true }).maxFocusBlocks).toBe(4);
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

  it("keeps the reason absent when a longer break is the only change to the heavy step", () => {
    const input = {
      steps: [{ ...step("normal", "normal"), dueAt: now + 10 * hour }, step("heavy", "heavy")],
      windows: [{ start: now, end: now + hour }], now, noon,
    };
    const low = placeBlocks({ ...input, capacity: capacityFor("low", 30) });
    const steady = placeBlocks({ ...input, capacity: capacityFor("steady", 30) });
    const lowFocus = low.blocks.filter(block => block.kind === "focus");
    const steadyFocus = steady.blocks.filter(block => block.kind === "focus");
    expect(lowFocus.map(block => block.stepId)).toEqual(["normal", "heavy"]);
    expect(steadyFocus.map(block => block.stepId)).toEqual(["normal", "heavy"]);
    expect(steadyFocus[1]?.start).toBe(now + 30 * 60_000);
    expect(lowFocus[1]?.start).toBe(now + 35 * 60_000);
    expect(low.reasonKey).toBeUndefined();
  });

  it("keeps the reason absent for a single morning heavy step already first on a good day", () => {
    const input = { steps: [step("heavy", "heavy")], windows: [{ start: now, end: now + hour }], now, noon };
    const good = placeBlocks({ ...input, capacity: capacityFor("good", 80) });
    const steady = placeBlocks({ ...input, capacity: capacityFor("steady", 80) });
    expect(good.blocks).toEqual(steady.blocks);
    expect(good.reasonKey).toBeUndefined();
  });

  it("counts a later start when longer work before the heavy step also contributes to the delay", () => {
    const input = {
      steps: [step("normal", "normal", 20), step("heavy", "heavy", 10), step("light", "light", 25)],
      windows: [{ start: now, end: now + 45 * 60_000 }], now, noon, score: 30,
    };
    const low = placeBlocks({ ...input, capacity: capacityFor("low", input.score) });
    const steady = placeBlocks({ ...input, capacity: capacityFor("steady", input.score) });
    const lowFocus = low.blocks.filter(block => block.kind === "focus");
    const steadyFocus = steady.blocks.filter(block => block.kind === "focus");
    expect(steadyFocus.map(block => block.stepId)).toEqual(["normal", "heavy"]);
    expect(lowFocus.map(block => block.stepId)).toEqual(["light", "heavy"]);
    expect(steadyFocus[1]?.start).toBe(now + 25 * 60_000);
    expect(lowFocus[1]?.start).toBe(now + 35 * 60_000);
    expect(low.reasonKey).toBe("low_heavy_later");
  });

  it("explains a heavy step moved into a later window even when the order is unchanged", () => {
    const input = {
      steps: [{ ...step("normal", "normal"), dueAt: now + 10 * hour }, step("heavy", "heavy")],
      windows: [{ start: now, end: now + 55 * 60_000 }, { start: noon, end: noon + 25 * 60_000 }], now, noon,
    };
    const low = placeBlocks({ ...input, capacity: capacityFor("low", 30) });
    const steady = placeBlocks({ ...input, capacity: capacityFor("steady", 30) });
    expect(low.blocks.find(block => block.stepId === "heavy")?.start).toBe(noon);
    expect(steady.blocks.find(block => block.stepId === "heavy")?.start).toBe(now + 30 * 60_000);
    expect(low.reasonKey).toBe("low_heavy_later");
  });

  it("explains a promotion when the heavy step takes the only available morning slot", () => {
    const input = {
      steps: [step("normal", "normal"), step("heavy", "heavy")],
      windows: [{ start: now, end: now + 25 * 60_000 }], now, noon,
    };
    const plan = placeBlocks({ ...input, capacity: capacityFor("good", 80) });
    expect(plan.blocks[0]?.stepId).toBe("heavy");
    expect(plan.reasonKey).toBe("good_heavy_morning");
  });

  it("fits every focus and break into its window without overlap after deferring heavy work", () => {
    const windows = [
      { start: noon, end: noon + hour },
      { start: now + 2 * hour, end: now + 2 * hour + 35 * 60_000 },
      { start: now, end: now + hour },
    ];
    const plan = placeBlocks({
      steps: [step("normal", "normal"), step("heavy-1", "heavy"), step("heavy-2", "heavy"), step("heavy-3", "heavy")],
      windows, now, noon, capacity: capacityFor("low", 30),
    });
    expect(plan.blocks.filter(block => block.kind === "focus").map(block => block.stepId))
      .toEqual(["normal", "heavy-1", "heavy-2", "heavy-3"]);
    for (const window of windows) {
      expect(plan.blocks.some(block => block.kind === "focus" && block.start >= window.start && block.end <= window.end)).toBe(true);
    }
    let previousEnd = now;
    for (const block of plan.blocks) {
      expect(block.start).toBeGreaterThanOrEqual(previousEnd);
      expect(windows.some(window => block.start >= window.start && block.end <= window.end)).toBe(true);
      previousEnd = block.end;
    }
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
