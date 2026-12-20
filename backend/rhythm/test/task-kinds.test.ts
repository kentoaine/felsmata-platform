import { describe, expect, it } from "vitest";
import {
  MAX_TASK_MINUTES, estimateTask, planSteps, splitPhaseMinutes, type TaskKindSpec, type TaskPhaseSpec,
} from "../src/task-kinds.js";

const phase = (key: string, over: Partial<TaskPhaseSpec> = {}): TaskPhaseSpec => ({
  key, name: `工程${key}`, todo: `${key}をやる。`, steps: [`${key}を準備する`, `${key}を仕上げる`],
  fixedMinutes: 10, minutesPerUnit: 4, skippable: false, load: "normal", ...over,
});
const toy: TaskKindSpec = {
  kind: "slides", label: "試し", useWhen: "試しの種類。", unit: "枚", defaultQuantity: 5, maxQuantity: 1000, sources: [], hearingQuestions: [],
  phases: [phase("aa"), phase("bb", { skippable: true, load: "heavy" }), phase("cc", { fixedMinutes: 0, minutesPerUnit: 1, load: "light" })],
};
const chars = (text: string) => Array.from(text).length;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const minutesOf = (estimate: ReturnType<typeof estimateTask>) => estimate.phases.map(entry => entry.minutes);

describe("estimateTask", () => {
  it("uses the default quantity and rounds each phase to 5 minutes with a 5 minute floor", () => {
    const estimate = estimateTask(toy, null, []);
    expect(estimate.quantity).toBe(5);
    expect(minutesOf(estimate)).toEqual([30, 30, 5]);
    expect(estimate.phases.map(entry => entry.baseMinutes)).toEqual([30, 30, 5]);
    expect(estimate.totalMinutes).toBe(65);
    expect(estimate.capped).toBe(false);
    expect(estimateTask(toy, 1, []).phases[2]?.minutes).toBe(5);
    expect(estimateTask(toy, 3, []).phases[0]?.minutes).toBe(20);
    expect(estimateTask({ ...toy, phases: [phase("aa", { fixedMinutes: 0, minutesPerUnit: 0.5 })] }, 7, []).totalMinutes).toBe(5);
  });

  it("multiplies the phase, whole-kind and actuals weights and the scale, leaving baseMinutes untouched", () => {
    const estimate = estimateTask(toy, 5, [
      { phaseKey: "aa", multiplier: 2, skip: false },
      { phaseKey: "*", multiplier: 1.5, skip: false },
      { phaseKey: "@actuals", multiplier: 0.8, skip: false },
    ], 1.25);
    expect(minutesOf(estimate)).toEqual([90, 45, 10]);
    expect(estimate.phases.map(entry => entry.baseMinutes)).toEqual([30, 30, 5]);
  });

  it("skips only skippable phases and keeps them with zero minutes", () => {
    const estimate = estimateTask(toy, 5, [
      { phaseKey: "aa", multiplier: 1, skip: true },
      { phaseKey: "bb", multiplier: 1, skip: true },
    ]);
    expect(estimate.phases[0]).toMatchObject({ key: "aa", skipped: false, minutes: 30 });
    expect(estimate.phases[1]).toMatchObject({ key: "bb", skipped: true, minutes: 0, baseMinutes: 30 });
    expect(estimate.totalMinutes).toBe(35);
  });

  it("takes the load of the longest phase and prefers the heavier one on a tie", () => {
    expect(estimateTask(toy, 5, []).load).toBe("heavy");
    expect(estimateTask(toy, 5, [{ phaseKey: "bb", multiplier: 1, skip: true }]).load).toBe("normal");
    expect(estimateTask(toy, 5, [{ phaseKey: "aa", multiplier: 3, skip: false }]).load).toBe("normal");
  });

  it("shrinks every phase by the same ratio to fit 2,400 minutes and reports capped", () => {
    const estimate = estimateTask(toy, 400, [{ phaseKey: "*", multiplier: 4, skip: false }], 3);
    expect(estimate.capped).toBe(true);
    expect(estimate.totalMinutes).toBeLessThanOrEqual(MAX_TASK_MINUTES);
    expect(estimate.totalMinutes).toBe(MAX_TASK_MINUTES);
    expect(estimate.phases.every(entry => entry.minutes % 5 === 0 && entry.minutes >= 5)).toBe(true);
    const [first, second, third] = minutesOf(estimate);
    expect(Math.abs((first ?? 0) - (second ?? 0))).toBeLessThanOrEqual(5);
    expect((first ?? 0) / (third ?? 1)).toBeCloseTo(1610 / 400, 0);
    expect(estimateTask(toy, 100, []).capped).toBe(false);
  });

  it("fills a capped plan back up to exactly 2,400 minutes and never shrinks as the quantity grows", () => {
    let previous = 0;
    for (let quantity = 1; quantity <= 120; quantity++) {
      const estimate = estimateTask(toy, quantity, [{ phaseKey: "*", multiplier: 1.5, skip: false }]);
      if (estimate.capped) expect(estimate.totalMinutes).toBe(MAX_TASK_MINUTES);
      expect(estimate.totalMinutes).toBeGreaterThanOrEqual(previous);
      previous = estimate.totalMinutes;
    }
  });

  it("keeps minimal phases at 5 minutes when the cap shrinks a lopsided plan", () => {
    const lopsided: TaskKindSpec = { ...toy, phases: [phase("aa", { fixedMinutes: 5000, minutesPerUnit: 0 }), phase("bb", { fixedMinutes: 5, minutesPerUnit: 0 })] };
    const estimate = estimateTask(lopsided, 1, []);
    expect(estimate.capped).toBe(true);
    expect(minutesOf(estimate)).toEqual([2395, 5]);
  });

  it("rejects a quantity or scale outside the allowed range", () => {
    expect(() => estimateTask(toy, 0, [])).toThrow(RangeError);
    expect(() => estimateTask(toy, 2.5, [])).toThrow(RangeError);
    expect(() => estimateTask(toy, 1001, [])).toThrow(RangeError);
    expect(() => estimateTask(toy, 5, [], 0)).toThrow(RangeError);
  });
});

describe("splitPhaseMinutes", () => {
  it.each([
    [0, []], [5, [5]], [20, [20]], [25, [25]], [30, [15, 15]], [35, [20, 15]], [40, [25, 15]], [45, [25, 20]],
    [50, [25, 25]], [55, [25, 15, 15]], [60, [25, 20, 15]], [75, [25, 25, 25]], [85, [25, 25, 20, 15]],
  ])("splits %i minutes", (minutes, expected) => {
    expect(splitPhaseMinutes(minutes)).toEqual(expected);
  });

  it("always yields steps of 5 to 25 minutes that add up to the input", () => {
    for (let minutes = 5; minutes <= 2400; minutes += 5) {
      const steps = splitPhaseMinutes(minutes);
      expect(sum(steps)).toBe(minutes);
      expect(steps.every(step => step >= 5 && step <= 25)).toBe(true);
    }
  });
});

describe("planSteps", () => {
  const estimate = estimateTask(toy, 5, []); // aa 30, bb 30, cc 5
  const none = { byPhase: new Map<string, number>(), unassigned: 0 };

  it("splits each phase and numbers untitled steps by phase name", () => {
    expect(planSteps(estimate, none)).toEqual([
      { phaseKey: "aa", title: "工程aa(1/2)", minutes: 15 }, { phaseKey: "aa", title: "工程aa(2/2)", minutes: 15 },
      { phaseKey: "bb", title: "工程bb(1/2)", minutes: 15 }, { phaseKey: "bb", title: "工程bb(2/2)", minutes: 15 },
      { phaseKey: "cc", title: "工程cc(1/1)", minutes: 5 },
    ]);
  });

  it("subtracts finished minutes per phase and drops phases with nothing left", () => {
    const steps = planSteps(estimate, { byPhase: new Map([["aa", 30], ["bb", 5], ["cc", 50]]), unassigned: 0 });
    expect(steps).toEqual([
      { phaseKey: "bb", title: "工程bb(1/1)", minutes: 25 },
    ]);
  });

  it("takes unassigned finished minutes from the first phases in order", () => {
    const steps = planSteps(estimate, { byPhase: new Map([["aa", 10]]), unassigned: 25 });
    expect(steps.map(step => [step.phaseKey, step.minutes])).toEqual([["bb", 25], ["cc", 5]]);
    expect(sum(steps.map(step => step.minutes))).toBe(estimate.totalMinutes - 10 - 25);
  });

  it("uses given titles in order, fills missing ones and drops extras", () => {
    const titles = new Map([["aa", ["案を出す"]], ["bb", ["一", "二", "余り"]], ["zz", ["知らない工程"]]]);
    const steps = planSteps(estimate, none, titles);
    expect(steps.map(step => step.title)).toEqual(["案を出す", "工程aa(2/2)", "一", "二", "工程cc(1/1)"]);
  });

  it("ignores blank titles and keeps a title within 120 characters", () => {
    const steps = planSteps(estimate, none, new Map([["aa", ["  ", "あ".repeat(130)]]]));
    expect(steps[0]?.title).toBe("工程aa(1/2)");
    expect(chars(steps[1]?.title ?? "")).toBe(120);
  });
});
