import { equal, ok } from "node:assert/strict";
import { it } from "vitest";
import { estimateCapacity, projectCapacity, type Capacity } from "../src/index.js";

const levels = ["good", undefined, "usual", "tired", "exhausted"] as const;
const axes = ["time", "cognitive", "physical"] as const;
const keys = ["lastNight", "debt", "regularity", "hrv", "restingHeartRate"] as const;
const at = "2026-12-07T08:00:00+09:00";

function checkOrder(better: Capacity[], worse: Capacity[], same: boolean) {
  for (const [day, after] of worse.entries()) {
    const before = better[day];
    ok(before);
    for (const axis of axes) {
      if (same) equal(after[axis], before[axis]);
      else ok(after[axis] <= before[axis]);
    }
  }
}

function sweep(key: typeof keys[number], nights: number, days: number, ease: boolean | undefined, draw: () => number) {
  const sleep = { nights, lastNight: draw(), debt: draw(), regularity: draw() };
  const recovery = { days, hrv: draw(), restingHeartRate: draw() };
  const byLevel = new Map<typeof levels[number], Capacity[]>();
  const isRecovery = key === "hrv" || key === "restingHeartRate";
  for (let score = 100; score >= 0; score -= 10) {
    if (isRecovery) recovery[key] = score;
    else sleep[key] = score;
    let previous: Capacity[] | undefined;
    for (const level of levels) {
      const subjective = level && { level, at };
      const today = estimateCapacity({ version: 1, sleep, recovery, subjective, ease });
      const forecast = [today, projectCapacity(today, 1), projectCapacity(today, 2), projectCapacity(today, 3)];
      for (const result of forecast) {
        for (const axis of axes) ok(result[axis] >= 0.45 && result[axis] <= 1);
        ok(result.uncertainty >= 0.05 && result.uncertainty <= 0.35);
      }
      if (previous) checkOrder(previous, forecast, level === "usual");
      const higher = byLevel.get(level);
      if (higher) checkOrder(higher, forecast, isRecovery && score >= 60);
      byLevel.set(level, forecast);
      previous = forecast;
    }
  }
}

it.each(keys)("%s を10点ずつ下げても今日から3日後までの余力は増えず、申告の順と上下限を守る", key => {
  let seed = 0x5eed1234;
  const draw = () => {
    seed = (Math.imul(1_664_525, seed) + 1_013_904_223) >>> 0;
    return 10 * Math.floor(seed / 2 ** 32 * 11);
  };
  for (const nights of [0, 1, 6, 7, 8, 28]) for (const days of [0, 13, 14, 15, 21, 27, 28, 29, 60]) {
    for (const ease of [undefined, true]) {
      for (let sample = 0; sample < 8; sample++) sweep(key, nights, days, ease, draw);
    }
  }
});

it("1点刻みでも昨夜の不足と負債の丸めで3日後の余力が増えない", () => {
  for (let debt = 0; debt <= 60; debt++) {
    let previous: Capacity | undefined;
    for (let lastNight = 60; lastNight >= 0; lastNight--) {
      const today = estimateCapacity({ version: 1, sleep: { nights: 28, lastNight, debt } });
      const third = projectCapacity(today, 3);
      if (previous) for (const axis of axes) ok(third[axis] <= previous[axis]);
      previous = third;
    }
  }
});

it("全得点がふだんなら観測日数を増やしても幅は広がらず、回復の13日目と14日目で変わらない", () => {
  for (const level of levels) for (const ease of [undefined, true]) {
    const subjective = level && { level, at };
    const width = (nights: number, days: number) => estimateCapacity({
      version: 1, sleep: { nights, lastNight: 60, debt: 60, regularity: 60 },
      recovery: { days, hrv: 60, restingHeartRate: 60 }, subjective, ease,
    }).uncertainty;
    for (let nights = 0; nights <= 28; nights++) for (let days = 0; days <= 60; days++) {
      const current = width(nights, days);
      if (nights > 0) ok(current <= width(nights - 1, days));
      if (days > 0) ok(current <= width(nights, days - 1));
      if (days === 14) equal(current, width(nights, 13));
    }
  }
});
