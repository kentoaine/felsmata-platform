import { describe, expect, it } from "vitest";
import { cognitiveLoad, personalizedEstimate } from "../src/task-estimates.js";

it("labels title-based estimates and gives the person's answer precedence", () => {
  expect(cognitiveLoad("実験結果の分析")).toEqual({ rating: 4, source: "estimated" });
  expect(cognitiveLoad("結果の提出").rating).toBe(2);
  expect(cognitiveLoad("散歩").source).toBe("estimated");
  expect(cognitiveLoad("実験結果の分析", 1)).toEqual({ rating: 1, source: "reported" });
});

describe("personal effort estimates", () => {
  const samples = [40, 60, 240].map(actualMinutes => ({ estimatedMinutes: 40, actualMinutes }));
  it("applies the median observed ratio and preserves a manual correction", () => {
    expect(personalizedEstimate(80, samples)).toBe(120);
    expect(personalizedEstimate(80, samples, 90)).toBe(90);
    expect(personalizedEstimate(null, [], 35)).toBe(35);
    expect(personalizedEstimate(null, samples)).toBeUndefined();
  });
  it("requires three usable observations", () => {
    expect(personalizedEstimate(80, [...samples.slice(0, 2), { estimatedMinutes: 0, actualMinutes: 50 }])).toBeUndefined();
    expect(personalizedEstimate(80, [])).toBeUndefined();
  });
});
