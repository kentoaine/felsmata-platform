import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capacityFor, conditionDrivers, type ConditionAxes, type ConditionDrivers } from "../src/index.js";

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
    expect(capacity.blockMinutes).toBe(25);
  });

  it("今日の目安がないときは軸を使わない", () => {
    expect(capacityFor("low", null, { sleep: "low", schedule: "low" })).toEqual(capacityFor("steady", 60));
  });
});
