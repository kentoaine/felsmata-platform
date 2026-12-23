import { describe, expect, it } from "vitest";
import { cognitiveLoad, effortRatios } from "../src/task-estimates.js";

it("labels title-based estimates and gives the person's answer precedence", () => {
  expect(cognitiveLoad("実験結果の分析")).toEqual({ rating: 4, source: "estimated" });
  expect(cognitiveLoad("結果の提出").rating).toBe(2);
  expect(cognitiveLoad("散歩").source).toBe("estimated");
  expect(cognitiveLoad("実験結果の分析", 1)).toEqual({ rating: 1, source: "reported" });
});

describe("実績による個人の補正", () => {
  const sample = (kind: string, estimatedMinutes: number, actualMinutes: number) => ({ kind, estimatedMinutes, actualMinutes });

  it("1件目から少し動き、同じ傾向が続くほど実績に近づく", () => {
    expect(effortRatios([sample("report", 20, 40)]).get("report")).toBe(1.25);
    const repeated = effortRatios(Array.from({ length: 9 }, () => sample("report", 20, 30)));
    expect(repeated.get("report")).toBeCloseTo((3 + 9 * 1.5) / 12);
  });

  it("種類を混ぜず、記録の無い種類は含めない", () => {
    const ratios = effortRatios([sample("report", 20, 40), sample("slides", 40, 20)]);
    expect([...ratios]).toEqual([["report", 1.25], ["slides", 0.875]]);
  });

  it("極端な1件は、平均する前に0.5〜2倍へ収める", () => {
    expect(effortRatios([sample("report", 5, 240)]).get("report")).toBe(1.25);
    expect(effortRatios([sample("report", 5, 240), sample("report", 20, 20)]).get("report")).toBe(1.2);
    expect(effortRatios([sample("report", 100, 1)]).get("report")).toBe(0.875);
  });

  it("比を取れない記録は件数にも入れない", () => {
    expect(effortRatios([sample("report", 0, 50), sample("report", 20, 0), sample("report", 20, Number.NaN)]).size).toBe(0);
  });
});
