import { deepStrictEqual, ok } from "node:assert/strict";
import { expect, it } from "vitest";
import { estimateCapacity, legacyCapacity, projectCapacity, summarizeCapacity, type Capacity, type CapacitySignals } from "../src/index.js";

const reported = (level: NonNullable<CapacitySignals["subjective"]>["level"]) => ({ level, at: "2026-12-07T08:00:00+09:00" });
const usual = {
  version: 1, sleep: { lastNight: 60, debt: 60, regularity: 60, nights: 28 },
  recovery: { hrv: 60, restingHeartRate: 60, days: 60 }, subjective: reported("usual"),
} satisfies CapacitySignals;
const axes = ["time", "cognitive", "physical"] as const;

it("何も分からない日はふだんを中心に置き、下側は旧端末の記録なしと一致する", () => {
  const prior = estimateCapacity(undefined);
  expect(prior).toEqual({
    version: 1, time: 1, cognitive: 1, physical: 1, uncertainty: 0.25, basis: [],
    missing: ["sleep", "recovery", "subjective"], source: "prior",
  });
  expect(estimateCapacity({ version: 1 })).toEqual(prior);
  expect(estimateCapacity({ version: 1, sleep: { nights: 7 }, recovery: { days: 30 } })).toEqual(prior);
  expect(prior.time - prior.uncertainty).toBe(0.75);
});

it("要約は段階、根拠、欠けた軸、幅の有無の4項目に限る", () => {
  const summary = (signals: CapacitySignals) => summarizeCapacity(estimateCapacity(signals));
  expect(summary({ version: 1 })).toEqual({
    level: "steady", basis: [], missing: ["sleep", "recovery", "subjective"], uncertain: true,
  });
  expect(summary(usual)).toEqual({ level: "steady", basis: [], missing: [], uncertain: false });
  expect(summary({ ...usual, subjective: reported("good") }).level).toBe("good");
  expect(summary({ ...usual, subjective: reported("good"), sleep: { ...usual.sleep, debt: 30 } }).level).toBe("steady");
  expect(summary({ ...usual, ease: true }).level).toBe("low");
  expect(summary({ ...usual, subjective: reported("tired") }).level).toBe("low");
  expect(summary({ ...usual, sleep: { ...usual.sleep, lastNight: 0 } }).level).toBe("low");
});

it("入力の有無の全組み合わせで、1軸欠けるたびに幅を広げる", () => {
  const parts = ["sleep", "recovery", "subjective"] as const;
  function at(mask: number) {
    const signals: CapacitySignals = { version: 1 };
    for (const [index, key] of parts.entries()) if (mask & (1 << index)) Object.assign(signals, { [key]: usual[key] });
    const capacity = estimateCapacity(signals);
    expect(capacity.missing).toEqual(parts.filter((_, index) => !(mask & (1 << index))));
    return capacity.uncertainty;
  }
  for (let mask = 1; mask <= 7; mask++) {
    for (const bit of [1, 2, 4]) if (mask & bit) expect(at(mask ^ bit)).toBeGreaterThan(at(mask));
  }
  expect(estimateCapacity({ ...usual, sleep: { ...usual.sleep, nights: 3 } }).uncertainty)
    .toBeGreaterThan(estimateCapacity(usual).uncertainty);
  const severe = { ...usual, sleep: { nights: 1, debt: 0, lastNight: 0, regularity: 0 } };
  expect(estimateCapacity({ ...severe, sleep: undefined }).uncertainty).toBeGreaterThan(estimateCapacity(severe).uncertainty);
});

function noIncrease(previous: Capacity, current: Capacity) {
  for (const axis of axes) {
    ok(current[axis] <= previous[axis]);
    ok(current[axis] >= 0.45 && current[axis] <= 1);
  }
  ok(current.uncertainty >= 0 && current.uncertainty <= 0.35);
}

it("点数と申告を悪い方向へ動かしても、どの軸の余力も増えない", () => {
  for (const key of ["lastNight", "debt", "regularity", "hrv", "restingHeartRate"] as const) {
    for (const ease of [true, false]) {
      const prior = new Map<string, Capacity>();
      for (let score = 100; score >= 0; score--) {
        const measures = key === "hrv" || key === "restingHeartRate"
          ? { recovery: { ...usual.recovery, [key]: score } } : { sleep: { ...usual.sleep, [key]: score } };
        let previous = estimateCapacity(undefined);
        for (const level of ["good", "usual", "tired", "exhausted"] as const) {
          const signals = { ...usual, ...measures, ease, subjective: reported(level) };
          const capacity = estimateCapacity(signals);
          deepStrictEqual(estimateCapacity(signals, { sensitivity: 1 }), capacity);
          noIncrease(previous, capacity);
          noIncrease(prior.get(level) ?? estimateCapacity(undefined), capacity);
          previous = capacity;
          prior.set(level, capacity);
        }
      }
    }
  }
});

it("以前の6夜の負債が同じなら昨夜の不足が大きいほど余力は増えない", () => {
  for (const priorDebt of [0, 1, 3, 6, 8]) {
    for (const level of ["good", "usual", "tired", "exhausted"] as const) {
      let prior = estimateCapacity(undefined);
      for (let lastNight = 60; lastNight >= 0; lastNight -= 4) {
        const debt = 60 - priorDebt * 5 - (60 - lastNight) / 4;
        const sleep = { lastNight, debt, nights: 7, regularity: 60 };
        const current = estimateCapacity({ ...usual, subjective: reported(level), sleep });
        deepStrictEqual(current.basis.includes("sleep_debt"), priorDebt >= 3);
        noIncrease(prior, current);
        prior = current;
      }
    }
  }
});

it("短い睡眠は頭の上限を中心に、回復の低下は体の上限を中心に下げる", () => {
  const short = estimateCapacity({ ...usual, sleep: { ...usual.sleep, lastNight: 20 } });
  expect(short.basis).toEqual(["sleep_short"]);
  expect(1 - short.time).toBeCloseTo((1 - short.cognitive) / 2);
  expect(short.physical).toBeGreaterThan(short.cognitive);
  const recovery = (score: number, days = 60) => estimateCapacity({
    ...usual, recovery: { hrv: score, restingHeartRate: score, days },
  });
  expect(recovery(53).basis).toEqual([]);
  expect(recovery(52).basis).toEqual(["recovery_low"]);
  expect(recovery(20).physical).toBeLessThan(recovery(20).cognitive);
  expect(recovery(20, 1).physical).toBe(1);
});

it.each([[30, 60, 0.91], [50, 50, 0.97]])("元気で負債%d点のとき昨夜の悪化で余力が増えない", (debt, before, expected) => {
  const today = (lastNight: number) => estimateCapacity({
    version: 1, sleep: { lastNight, debt, nights: 28 }, subjective: reported("good"),
  });
  expect(today(before).cognitive).toBeCloseTo(expected, 12);
  expect(today(40).cognitive).toBeCloseTo(expected, 12);
});

it("元気で相殺した分は7夜の負債の判定に含め、先の日には申告前の不足を使う", () => {
  const sleep = { lastNight: 50, debt: 45, nights: 28 };
  const good = estimateCapacity({ version: 1, sleep, subjective: reported("good") });
  expect(good.basis).toEqual(["sleep_debt", "self_good"]);
  expect(projectCapacity(good, 1).cognitive).toBeCloseTo(0.91375, 12);
  const short = estimateCapacity({ version: 1, sleep: { lastNight: 30, nights: 28 }, subjective: reported("good") });
  expect(short.basis).toEqual(["self_good"]);
  expect(short.cognitive).toBeCloseTo(0.94, 12);
});

it("3日後も昨夜の不足を負債に含める", () => {
  const future = (lastNight: number) => projectCapacity(estimateCapacity({
    version: 1, sleep: { lastNight, debt: 45, nights: 28 },
  }), 3);
  expect(future(60).cognitive).toBeCloseTo(0.9775, 12);
  expect(future(40).cognitive).toBeCloseTo(0.9775, 12);
});

it("高いHRV点で心拍の減点を打ち消さない", () => {
  const physical = (hrv?: number) => estimateCapacity({
    version: 1, recovery: { hrv, restingHeartRate: 0, days: 28 },
  }).physical;
  expect(physical()).toBeCloseTo(0.8, 12);
  expect(physical(60)).toBeCloseTo(0.85, 12);
  expect(physical(100)).toBe(physical(60));
});

it("回復の重みがゼロの14日は13日と同じ幅にする", () => {
  const width = (days: number) => estimateCapacity({ ...usual, recovery: { ...usual.recovery, days } }).uncertainty;
  expect(width(13)).toBeCloseTo(0.11, 12);
  expect(width(14)).toBe(width(13));
  expect(width(21)).toBeCloseTo(0.085, 12);
  expect(width(28)).toBeCloseTo(0.06, 12);
});

it("元気の申告では昨夜の1時間を含む7夜の負債を半分残し、規則性と回復の減点を消す", () => {
  const sleep = { ...usual.sleep, debt: 25 };
  const debt = estimateCapacity({ ...usual, sleep });
  const good = estimateCapacity({
    ...usual, subjective: reported("good"), sleep: { ...sleep, lastNight: 40, regularity: 20 },
    recovery: { ...usual.recovery, hrv: 20 },
  });
  expect(good.basis).toContain("self_good");
  expect(good.basis).toContain("sleep_debt");
  for (const axis of axes) {
    expect(debt[axis]).toBeLessThan(1);
    expect(1 - good[axis]).toBeCloseTo((1 - debt[axis]) / 2);
  }
});

it.each([[60, 0], [50, 0], [40, 0], [30, 0.5], [0, 2]])(
  "元気でも昨夜 %d 点の不足は1時間分までしか相殺しない", (lastNight, left) => {
    const short = (60 - lastNight) / 20;
    const good = estimateCapacity({
      ...usual, subjective: reported("good"), sleep: { ...usual.sleep, lastNight, debt: 60 - (short + 6) * 5 },
      recovery: { hrv: 10, restingHeartRate: 0, days: 30 },
    });
    const kept = (6 + Math.min(1, short)) / 2;
    expect(good.cognitive).toBeCloseTo(1 - 0.12 * left - 0.03 * kept, 12);
    expect(good.time).toBeCloseTo(1 - 0.06 * left - 0.015 * kept, 12);
    expect(good.physical).toBeCloseTo(1 - 0.04 * left - 0.01 * kept, 12);
    expect(good.basis).not.toContain("recovery_low");
  },
);

it.each([[30, 60, 0.82, 0.91, 0.94], [0, 45, 0.64, 0.82, 0.88], [40, 25, 0.7, 0.85, 0.9]])(
  "昨夜 %d 点、直近7夜 %d 点で昨夜の不足を二重に引かない", (lastNight, debt, cognitive, time, physical) => {
    for (const subjective of [undefined, usual.subjective]) {
      const current = estimateCapacity({ ...usual, subjective, sleep: { ...usual.sleep, lastNight, debt } });
      expect(current.time).toBeCloseTo(time, 12);
      expect(current.cognitive).toBeCloseTo(cognitive, 12);
      expect(current.physical).toBeCloseTo(physical, 12);
    }
  },
);

it("回復は14日未満を欠測とし、28日まで重みを増やす。HRV 単独は弱く使う", () => {
  const recovery = (days: number, restingHeartRate?: number) => estimateCapacity({
    ...usual, recovery: { days, hrv: 30, restingHeartRate },
  });
  expect(recovery(13).missing).toEqual(["recovery"]);
  expect(recovery(14).basis).toEqual([]);
  expect(recovery(21).physical).toBeCloseTo(0.95);
  expect(recovery(28).physical).toBeCloseTo(0.9);
  expect(recovery(28, 30).physical).toBeCloseTo(0.85);
  expect(recovery(28, 90).basis).toEqual(["recovery_low"]);
  expect(recovery(28, 90).physical).toBeCloseTo(0.95, 12);
  expect(recovery(60, 0).physical).toBeCloseTo(0.8);
});

it("疲れの申告と控えめを掛け合わせ、推定の幅には基準日数と不足の大きさを反映する", () => {
  expect(estimateCapacity(usual).uncertainty).toBeCloseTo(0.06);
  const short = estimateCapacity({ ...usual, sleep: { ...usual.sleep, lastNight: 30 } });
  expect(short.uncertainty).toBeCloseTo(0.096);
  expect(estimateCapacity({ ...usual, subjective: reported("tired") })).toMatchObject({
    time: 0.8, cognitive: 0.8, physical: 0.85, basis: ["self_tired"],
  });
  const tired = estimateCapacity({ ...usual, subjective: reported("exhausted"), ease: true });
  expect(tired.time).toBeCloseTo(0.48);
  expect(tired.physical).toBeCloseTo(0.52);
  expect(tired.basis).toEqual(["self_tired", "ease"]);
});

it("先の日は昨夜の不足とそれ以前の負債を別々に持ち越し、申告や控えめは引き継がない", () => {
  const sleep = { ...usual.sleep, lastNight: 20, debt: 20 };
  const today = estimateCapacity({ ...usual, sleep, ease: true, subjective: reported("tired") });
  expect(projectCapacity(today, 0)).toEqual(today);
  const baseline = { time: 0.9, cognitive: 0.85, physical: 1 };
  for (const [days, time, cognitive, physical] of [
    [1, 0.7725, 0.595, 0.915], [2, 0.825, 0.70, 0.95], [3, 0.87, 0.79, 0.98], [42, 0.9, 0.85, 1],
  ] as const) {
    const future = projectCapacity(today, days, { usual: baseline });
    expect(future.source).toBe("prior");
    expect(future.time).toBeCloseTo(time, 12);
    expect(future.cognitive).toBeCloseTo(cognitive, 12);
    expect(future.physical).toBeCloseTo(physical, 12);
    expect(future.uncertainty).toBeCloseTo(Math.min(0.35, today.uncertainty + days * 0.05));
  }
  const debt = estimateCapacity({ ...usual, sleep: { ...usual.sleep, debt: 30 } });
  expect(projectCapacity(debt, 1).cognitive).toBeCloseTo(1 - 0.18 * 0.75);
  const later = projectCapacity(estimateCapacity({ ...usual, ease: true }), 1);
  expect(later).toMatchObject({ time: 1, cognitive: 1, physical: 1, basis: [] });
});

it.each(["good", "usual", "tired", "exhausted"] as const)(
  "申告 %s と回復の減点や抑えめの選択を睡眠の不足と取り違えて持ち越さない", level => {
    const sleep = { lastNight: 20, debt: 20, nights: 28 };
    const mixed = estimateCapacity({
      version: 1, sleep, recovery: { days: 30, hrv: 10, restingHeartRate: 20 }, ease: true, subjective: reported(level),
    });
    const tomorrow = projectCapacity(mixed, 1);
    expect(tomorrow.cognitive).toBeCloseTo(1 - 0.12 - 0.135);
    expect(tomorrow.physical).toBeCloseTo(1 - 0.04 - 0.045);
    expect(tomorrow.time).toBeCloseTo(1 - (0.12 + 0.135) / 2);
    expect(tomorrow.basis).toEqual(["sleep_short", "sleep_debt"]);
    expect(summarizeCapacity(mixed)).not.toHaveProperty("carry");
  },
);

it.each([["usual", 1], ["short", 0.8], ["very_short", 0.63], ["unknown", 0.75]] as const)(
  "旧端末の %s で回復と控えめの全組み合わせを保つ", (rest, base) => {
    for (const recoveryLow of [false, true]) for (const ease of [false, true]) {
      const capacity = legacyCapacity({ rest, recoveryLow, ease });
      const expected = Math.max(0.45, (base - (recoveryLow ? 0.1 : 0)) * (ease ? 0.8 : 1));
      expect(capacity.source).toBe("legacy");
      for (const axis of axes) expect(capacity[axis] - capacity.uncertainty).toBeCloseTo(expected);
    }
  },
);
