import { describe, expect, it } from "vitest";
import { capacityFor, isHeavyDeferred, isHeavyPromoted, orderForCondition, placeBlocks, type PendingStep, type PlacementLevel } from "../src/index.js";

const now = Date.parse("2026-12-07T09:00:00+09:00");
const hour = 3_600_000;

describe("capacityFor", () => {
  it.each([
    { level: "low", score: 0, blocks: 6, rest: 10, cadence: 2, longRest: 20, heavy: "later" },
    { level: "steady", score: 60, blocks: 10, rest: 5, cadence: 4, longRest: 15, heavy: "unchanged" },
    { level: "good", score: 88, blocks: 12, rest: 5, cadence: 4, longRest: 15, heavy: "earlier" },
  ] as const)("uses the existing focus and rest limits for $level", ({ level, score, blocks, rest, cadence, longRest, heavy }) => {
    expect(capacityFor(level, score)).toEqual({
      level, blockMinutes: 25, maxFocusBlocks: blocks, breakMinutes: rest,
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
    expect(capacityFor(level, 60, {}, { eased: true })).toMatchObject({ maxFocusBlocks: Math.min(4, capacityFor(level, 60).maxFocusBlocks), ...easedRest });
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

function step(id: string, load: PendingStep["load"]): PendingStep {
  return { taskId: id, stepId: id, taskTitle: id, stepTitle: "", load, dueAt: null, todayActions: 1 };
}

describe("placeBlocks", () => {
  const noon = now + 3 * hour;
  const afternoon = { start: noon, end: noon + 4 * hour };
  const steps = [step("normal", "normal"), step("heavy-1", "heavy"), step("light", "light"), step("heavy-2", "heavy")];

  it.each([
    { eased: false, at: 90, next: 130, rest: 15 },
    { eased: true, at: 35, next: 80, rest: 20 },
  ])("仮置きと合意枠を時刻順に通算し、約束の直後に長い休憩をとる $eased", ({ eased, at, next, rest }) => {
    const start = now + at * 60_000;
    const end = start + 25 * 60_000;
    const reserved = [{ kind: "focus" as const, taskId: "fixed", stepId: "first", title: "確認", start, end }];
    const input = { now, noon, steps, reserved, capacity: capacityFor("steady", 60, {}, { eased }),
      windows: [{ start: now, end: start }, { start: end, end: noon }] };
    const { blocks } = placeBlocks(input);
    const index = blocks.findIndex(b => b.taskId === "fixed");
    expect(blocks.filter(block => block.kind === "focus").length).toBeLessThanOrEqual(input.capacity.maxFocusBlocks);
    expect(blocks[index]).toEqual(reserved[0]);
    expect(blocks[index + 1]).toEqual({ kind: "break", start: end, end: end + rest * 60_000, title: "休憩" });
    expect(blocks[index + 2]).toMatchObject({ kind: "focus", start: now + next * 60_000 });
    expect(placeBlocks(input).blocks).toEqual(blocks);
  });

  it("向く帯の開始をまたぐ集中や休憩を入れず、後半への移動でも帯を守る", () => {
    const windows = [{ start: now, end: noon + hour }];
    const preferred = [{ start: now + 30 * 60_000, end: now + 55 * 60_000 }];
    const plan = placeBlocks({ windows, now, noon, steps: steps.slice(0, 2), capacity: capacityFor("low", 30),
      focusWindows: { heavy: { allowed: windows, preferred } } });
    expect(plan.blocks[0]).toMatchObject({ stepId: "heavy-1", start: preferred[0]?.start });
    expect(plan.blocks[1]).toMatchObject({ kind: "break", end: now + 65 * 60_000 });
    expect(plan.blocks[2]).toMatchObject({ stepId: "normal", start: now + 65 * 60_000 });
    expect(plan.reasonKey).toBe("time_suits_heavy");
  });

  it("向く帯が短くて入らなければ避ける帯の外で後半に寄せ、締切が迫るときだけ例外にする", () => {
    const windows = [{ start: now, end: noon + 2 * hour }];
    const allowed = [{ start: now, end: now + hour }, { start: noon + hour, end: noon + 2 * hour }];
    const focusWindows = { heavy: { allowed, preferred: [{ start: now, end: now + 15 * 60_000 }] } };
    const input = { now, noon, windows, focusWindows, capacity: capacityFor("low", 30) };
    const heavy = step("a", "heavy");
    expect(placeBlocks({ ...input, steps: [heavy] }).blocks[0]?.start).toBe(noon + hour);
    const due = { ...heavy, dueAt: noon + 30 * 60_000 };
    const plan = placeBlocks({ ...input, now: noon, steps: [due] });
    expect(plan.blocks[0]?.start).toBe(noon);
    expect(plan.reasonKey).toBe("deadline_over_avoid");
  });

  it("締切の近い2件のうち、帯の外に入る1件には例外を使わない", () => {
    const windows = [{ start: now, end: noon + 30 * 60_000 }];
    const allowed = [{ start: noon, end: noon + 30 * 60_000 }];
    const tasks = ["a", "b"].map(id => ({ ...step(id, "heavy"), dueAt: noon + hour }));
    const plan = placeBlocks({ windows, now, noon, steps: tasks, capacity: capacityFor("steady", 60),
      focusWindows: { heavy: { allowed, preferred: [] } } });
    expect(plan.blocks.filter(b => b.kind === "focus").map(b => b.start)).toEqual([now, noon]);
    expect(plan.reasonKey).toBe("deadline_over_avoid");
  });

  it("締切の近い作業どうしで順番を変えれば避けられる場合は例外を使わない", () => {
    const windows = [{ start: now, end: now + hour }];
    const allowed = [{ start: now, end: now + 25 * 60_000 }];
    const tasks = steps.slice(0, 2).map(s => ({ ...s, dueAt: noon }));
    const plan = placeBlocks({ windows, now, noon, steps: tasks, capacity: capacityFor("steady", 60),
      focusWindows: { heavy: { allowed, preferred: [] } } });
    expect(plan.blocks.filter(b => b.kind === "focus").map(b => b.taskId)).toEqual(["heavy-1", "normal"]);
    expect(plan.reasonKey).toBe("time_avoid");
  });

  it("一方を向く帯に寄せると他方を避ける帯にしか置けないときは、両方とも避ける帯の外へ置く", () => {
    const windows = [{ start: now, end: noon }];
    const tasks = steps.slice(1, 3).map(s => ({ ...s, dueAt: noon }));
    const plan = placeBlocks({ windows, now, noon, steps: tasks, capacity: capacityFor("steady", 60),
      focusWindows: {
        heavy: { allowed: windows, preferred: [{ start: now + 30 * 60_000, end: now + 55 * 60_000 }] },
        light: { allowed: [{ start: now + 35 * 60_000, end: now + hour }], preferred: [] },
      } });
    expect(plan.blocks.filter(b => b.kind === "focus").map(b => b.start)).toEqual([now, now + 35 * 60_000]);
    expect(plan.reasonKey).toBe("time_avoid");
  });

  it("余裕が低い日も、長い休憩を守れる順で締切の3件を残す", () => {
    const windows = [{ start: now, end: now + 31 * 60_000 }, { start: noon, end: noon + 70 * 60_000 }];
    const due = [0, 1, 2].map(i => ({ ...step(String(i), "heavy"), dueAt: noon + 70 * 60_000 }));
    const plan = placeBlocks({ windows, now, noon, steps: [...due, step("short", "light")], capacity: capacityFor("low", 30),
      focusWindows: { light: { allowed: [], preferred: [] } } });
    expect(plan.blocks.filter(b => b.kind === "focus").map(b => b.start)).toEqual([now, noon, noon + 45 * 60_000]);
    expect(plan.blocks.find(b => b.start === noon + 25 * 60_000)).toMatchObject({ kind: "break", end: noon + 45 * 60_000 });
    const earlier = placeBlocks({ windows, now, noon, steps: due.map(s => ({ ...s, dueAt: noon + hour })),
      capacity: capacityFor("low", 30), focusWindows: { heavy: { allowed: windows, preferred: [] } } });
    expect(earlier.blocks.filter(b => b.kind === "focus").map(b => b.start)).toEqual([now, noon]);
  });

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

  it("全ての行動が同じ1枠でも、軽い行動を先に置き、入らない行動を見送る", () => {
    const input = {
      steps: [step("normal", "normal"), step("heavy", "heavy"), step("light", "light")],
      windows: [{ start: now, end: now + 60 * 60_000 }], now, noon, score: 30,
    };
    const low = placeBlocks({ ...input, capacity: capacityFor("low", input.score) });
    const steady = placeBlocks({ ...input, capacity: capacityFor("steady", input.score) });
    const lowFocus = low.blocks.filter(block => block.kind === "focus");
    const steadyFocus = steady.blocks.filter(block => block.kind === "focus");
    expect(steadyFocus.map(block => block.stepId)).toEqual(["normal", "heavy"]);
    expect(lowFocus.map(block => block.stepId)).toEqual(["light", "normal"]);
    expect(steadyFocus[1]?.start).toBe(now + 30 * 60_000);
    expect(lowFocus[1]?.start).toBe(now + 35 * 60_000);
    expect(low.reasonKey).toBeUndefined();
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

  it("空きがあっても1日の上限個数までしか入れない", () => {
    const plan = placeBlocks({
      steps: [step("first", "normal"), step("second", "normal"), step("short", "light")],
      windows: [afternoon], now, noon, capacity: { ...capacityFor("steady", 65), maxFocusBlocks: 2 },
    });
    expect(plan.blocks.filter(block => block.kind === "focus").map(block => block.stepId)).toEqual(["first", "second"]);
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
