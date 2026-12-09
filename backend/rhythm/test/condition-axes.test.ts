import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capacityFor, conditionDrivers, placeBlocks, type ConditionAxes, type ConditionDrivers, type PendingStep } from "../src/index.js";

interface DriverVector {
  name: string;
  axes: ConditionAxes;
  expected: ConditionDrivers;
}

const vectors = JSON.parse(readFileSync(new URL("../fixtures/condition-drivers.json", import.meta.url), "utf8")) as DriverVector[];

describe("conditionDrivers（iPhone と共通のベクトル）", () => {
  it.each(vectors)("$name", ({ axes, expected }) => {
    expect(conditionDrivers(axes)).toEqual(expected);
  });
});

describe("capacityFor の軸ごとの調整", () => {
  it("軸がないときは段階だけの結果と同じ", () => {
    for (const level of ["low", "steady", "good"] as const) {
      expect(capacityFor(level, 60, {})).toEqual(capacityFor(level, 60));
      expect(capacityFor(level, 60, { sleep: "mid", recovery: "high", schedule: "mid" })).toEqual(capacityFor(level, 60));
    }
  });

  it("睡眠が短めの日は、段階が高めでも重い作業を後半に置き休憩を長めにする", () => {
    expect(capacityFor("good", 75, { sleep: "low" })).toMatchObject({
      level: "good", heavyPlacement: "later", breakMinutes: 10, longBreakEvery: 2, longBreakMinutes: 20, maxFocusBlocks: 12, shortSleep: true,
    });
  });

  it("回復の傾向が低めの日は休憩を長めにし、重い作業を前半に寄せない", () => {
    expect(capacityFor("good", 75, { recovery: "low" })).toMatchObject({ heavyPlacement: "unchanged", breakMinutes: 10, longBreakEvery: 2 });
    expect(capacityFor("steady", 60, { recovery: "low" })).toMatchObject({ heavyPlacement: "unchanged", breakMinutes: 10 });
  });

  it.each([
    { level: "good", blocks: 6 }, { level: "steady", blocks: 6 }, { level: "low", blocks: 6 },
  ] as const)("予定のゆとりがほぼない $level の日は集中を $blocks 回までにする", ({ level, blocks }) => {
    const capacity = capacityFor(level, 60, { schedule: "low" });
    expect(capacity.maxFocusBlocks).toBe(blocks);
    expect(capacity.maxFocusMinutes).toBe(blocks * 25);
  });

  it("今日の目安がないときは軸を使わない", () => {
    expect(capacityFor("low", null, { sleep: "low", schedule: "low" })).toEqual(capacityFor("steady", 60));
  });
});

describe("睡眠が短めの日の配置", () => {
  const now = Date.parse("2026-12-07T09:00:00+09:00");
  const noon = Date.parse("2026-12-07T12:00:00+09:00");
  const step = (id: string, load: PendingStep["load"]): PendingStep =>
    ({ taskId: id, stepId: id, taskTitle: id, stepTitle: "", minutes: 25, load, dueAt: null, todayBudgetMinutes: 25 });
  const steps = [step("heavy", "heavy"), step("normal", "normal"), step("light", "light")];
  const windows = [{ start: now, end: now + 8 * 3_600_000 }];

  it("段階がいつもどおりでも重い作業を正午以降に置き、理由を睡眠にする", () => {
    const plan = placeBlocks({ now, noon, windows, steps, capacity: capacityFor("steady", 60, { sleep: "low" }) });
    const focus = plan.blocks.filter(block => block.kind === "focus");
    expect(focus[0]?.stepId).toBe("light");
    expect(focus.find(block => block.stepId === "heavy")?.start).toBeGreaterThanOrEqual(noon);
    expect(plan.reasonKey).toBe("sleep_heavy_later");
  });

  it("段階が低めで睡眠も短めなら、理由は睡眠を優先する", () => {
    const plan = placeBlocks({ now, noon, windows, steps, capacity: capacityFor("low", 30, { sleep: "low" }) });
    expect(plan.reasonKey).toBe("sleep_heavy_later");
  });

  it("睡眠が真ん中なら低めの日の理由のまま", () => {
    const plan = placeBlocks({ now, noon, windows, steps, capacity: capacityFor("low", 30, { sleep: "mid" }) });
    expect(plan.reasonKey).toBe("low_heavy_later");
  });
});
