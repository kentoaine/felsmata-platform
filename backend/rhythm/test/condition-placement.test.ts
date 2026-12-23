import { describe, expect, it } from "vitest";
import { capacityFor } from "../src/index.js";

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
