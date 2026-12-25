import { deepStrictEqual, ok } from "node:assert/strict";
import { expect, it } from "vitest";
import { estimateCapacity, legacyCapacity, projectCapacity, type Capacity, type CapacitySignals } from "../src/index.js";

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
});

function noIncrease(previous: Capacity, current: Capacity) {
  for (const axis of axes) {
    ok(current[axis] <= previous[axis]);
    ok(current[axis] >= 0.45 && current[axis] <= 1);
  }
  ok(current.uncertainty >= 0 && current.uncertainty <= 0.25);
}

it("全ての点数と申告で、悪い方向へ動かしてもどの軸の余力も増えず、補正には上下限がある", () => {
  for (const sensitivity of [0.1, 0.5, 1, 1.5, 3]) {
    for (const key of ["lastNight", "debt", "regularity", "hrv", "restingHeartRate"] as const) {
      for (const ease of [true, false]) {
        let prior = estimateCapacity(undefined);
        for (let score = 100; score >= 0; score--) {
          const measures = key === "hrv" || key === "restingHeartRate"
            ? { recovery: { ...usual.recovery, [key]: score } } : { sleep: { ...usual.sleep, [key]: score } };
          let previous = estimateCapacity(undefined);
          for (const level of ["good", "usual", "tired", "exhausted"] as const) {
            const signals = { ...usual, ...measures, ease, subjective: reported(level) };
            const capacity = estimateCapacity(signals, { sensitivity });
            noIncrease(previous, capacity);
            previous = capacity;
            if (level === "usual") {
              noIncrease(prior, capacity);
              prior = capacity;
            }
            if (sensitivity < 0.5 || sensitivity > 1.5) {
              deepStrictEqual(estimateCapacity(signals, { sensitivity: sensitivity < 0.5 ? 0.5 : 1.5 }), capacity);
            }
          }
        }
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

it("元気の申告は直近の減点を消し、睡眠負債だけは半分残す", () => {
  const sleep = { ...usual.sleep, debt: 30 };
  const debt = estimateCapacity({ ...usual, sleep });
  const good = estimateCapacity({
    ...usual, subjective: reported("good"), sleep: { ...sleep, lastNight: 10, regularity: 20 },
    recovery: { ...usual.recovery, hrv: 20 },
  });
  expect(good.basis).toContain("self_good");
  expect(good.basis).toContain("sleep_debt");
  for (const axis of axes) {
    expect(debt[axis]).toBeLessThan(1);
    expect(1 - good[axis]).toBeCloseTo((1 - debt[axis]) / 2);
  }
});

it("翌日と翌々日は負債だけを半分、4分の1と持ち越す。3日後は個人のふだんに戻る", () => {
  const sleep = { ...usual.sleep, debt: 30 };
  const debt = estimateCapacity({ ...usual, sleep });
  const today = estimateCapacity({ ...usual, sleep: { ...sleep, lastNight: 20 }, ease: true, subjective: reported("tired") });
  expect(projectCapacity(today, 0)).toEqual(today);
  const baseline = { time: 0.9, cognitive: 0.85, physical: 1 };
  for (const [days, fraction] of [[1, 0.5], [2, 0.25], [3, 0], [42, 0]] as const) {
    const future = projectCapacity(today, days, { usual: baseline, debt: 30 });
    expect(future.basis).toEqual(fraction ? ["sleep_debt"] : []);
    expect(future.source).toBe("prior");
    for (const axis of axes) {
      expect(future[axis]).toBeCloseTo(baseline[axis] - (1 - debt[axis]) * fraction);
      expect(projectCapacity(debt, days)[axis]).toBeCloseTo(1 - (1 - debt[axis]) * fraction);
    }
  }
  expect(projectCapacity(estimateCapacity({ ...usual, ease: true }), 1)).toEqual(estimateCapacity(undefined));
});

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
