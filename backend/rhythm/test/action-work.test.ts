import { describe, expect, it } from "vitest";
import { actionMinutes, demandForLoad, fitToPhase } from "../src/index.js";

describe("行動の分数", () => {
  it.each([[2, 5], [5, 5], [12.4, 12], [180, 180], [400, 180]])("%f 分は5〜180分の整数 %i に収める", (given, expected) => {
    expect(actionMinutes(given)).toBe(expected);
  });
});

describe("負荷の段階だけが分かるときの3軸", () => {
  it.each([["light", 1], ["normal", 2], ["heavy", 3]] as const)("%s は必要な余力が %i になる", (load, need) => {
    const demand = demandForLoad(load);
    expect(Math.max(demand.cognitive, demand.physical)).toBe(need);
  });

  it("重い作業でも、分からない体と気持ちの負荷を重いと決めつけない", () => {
    expect(demandForLoad("heavy")).toEqual({ cognitive: 3, physical: 2, emotional: 2 });
  });
});

describe("工程の分数に合わせる", () => {
  it.each([[[40, 50], 90], [[30, 33], 90], [[57, 60], 90]])("3割以内のずれ %j は %i 分の工程でもそのまま使う", (minutes, phase) => {
    expect(fitToPhase(minutes, phase)).toBeNull();
  });

  it.each([
    { given: [10, 20], phase: 90, fitted: [30, 60] },
    { given: [120, 60], phase: 90, fitted: [60, 30] },
  ])("3割を超えたら比を保って合わせる $given", ({ given, phase, fitted }) => {
    expect(fitToPhase(given, phase)).toEqual(fitted);
  });

  it("分からない行動があれば、合計が近くても工程の分数を分ける", () => {
    expect(fitToPhase([null, null, null], 90)).toEqual([30, 30, 30]);
    expect(fitToPhase([50, null], 90)).toEqual([60, 30]);
    expect(fitToPhase([30, 60, null], 90)).toEqual([23, 47, 20]);
  });

  it("合わせた後も1個は5〜180分に収まる", () => {
    expect(fitToPhase([60, 5], 20)).toEqual([18, 5]);
    expect(fitToPhase([50], 600)).toEqual([180]);
  });
});
