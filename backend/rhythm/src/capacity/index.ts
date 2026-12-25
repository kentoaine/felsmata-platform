import type { Calibration, Capacity, CapacityHistory, CapacitySignals, LegacyCapacityInput } from "./types.js";

export type { Calibration, Capacity, CapacityHistory, CapacitySignals, LegacyCapacityInput } from "./types.js";

// 文献が示すのは関連の向き。作業量への換算と幅は製品上の初期値。
const model = {
  usual: 60, floor: 0.45, ceiling: 1, sensitivity: { min: 0.5, max: 1.5 },
  short: { points: 20, cognitive: 0.12, physical: 0.04, basis: 1, carry: [0, 0.5, 0.25] },
  debt: { points: 5, cognitive: 0.03, physical: 0.01, max: 8, basis: 3, carry: [0, 0.75, 0.5, 0.25], keep: 0.5 },
  irregular: { points: 10, cognitive: 0.03, max: 3, basis: 1 },
  timeShare: 0.5, nights: 7,
  recovery: {
    points: 15, minimumDays: 14, fullDays: 28, margin: 0.5, max: 2, hrvOnly: 0.75,
    time: 0.03, cognitive: 0.04, physical: 0.1,
  },
  subjective: {
    tired: { time: 0.8, cognitive: 0.8, physical: 0.85 },
    exhausted: { time: 0.6, cognitive: 0.6, physical: 0.65 },
  },
  ease: 0.8,
  uncertainty: {
    base: 0.06, sleep: 0.07, recovery: 0.05, subjective: 0.07, nights: 0.04, days: 0.03,
    penalty: 0.2, perDay: 0.05, min: 0.05, max: 0.35, observedMargin: 0.001,
  },
  legacy: { usual: 1, short: 0.8, very_short: 0.63, unknown: 0.75, recovery: 0.1 },
} as const;

const bounded = (n: number) => Math.max(model.floor, Math.min(model.ceiling, n));
const sensitivity = (personal?: Calibration) =>
  Math.max(model.sensitivity.min, Math.min(model.sensitivity.max, personal?.sensitivity ?? 1));

function sleepLoss(sleep: CapacitySignals["sleep"]) {
  if (!sleep || (sleep.lastNight ?? sleep.debt ?? sleep.regularity) === undefined) return;
  const below = (score?: number) => Math.max(0, model.usual - (score ?? model.usual));
  const short = below(sleep.lastNight) / model.short.points;
  const debt = Math.min(model.debt.max, Math.max(0, below(sleep.debt) / model.debt.points - short));
  const irregular = Math.min(model.irregular.max, below(sleep.regularity) / model.irregular.points);
  return { short, debt, irregular, nights: sleep.nights };
}

function recoveryLoss(recovery: CapacitySignals["recovery"]) {
  const { points, minimumDays, fullDays, margin, max, hrvOnly } = model.recovery;
  if (!recovery || recovery.days < minimumDays) return;
  const { hrv, restingHeartRate, days } = recovery;
  if (hrv === undefined && restingHeartRate === undefined) return;
  const h = (model.usual - (hrv ?? model.usual)) / points;
  const r = (model.usual - (restingHeartRate ?? model.usual)) / points;
  const change = hrv === undefined ? r : restingHeartRate === undefined ? hrvOnly * h : (h + r) / 2;
  const weight = Math.min(1, (days - minimumDays) / (fullDays - minimumDays));
  return { excess: weight * Math.min(max, Math.max(0, change - margin)), days };
}

function width(nights: number | undefined, days: number | undefined, subjective: boolean, sleep: number, recovery: number) {
  const u = model.uncertainty;
  const few = (count: number, target: number) => Math.max(0, target - count) / target;
  // 値のある軸の幅は、その軸が欠けたときの幅を超えない。
  const sleepWidth = nights === undefined ? u.sleep
    : Math.min(u.sleep - u.observedMargin, u.nights * few(nights, model.nights) + u.penalty * sleep);
  const recoveryWidth = days === undefined ? u.recovery
    : Math.min(u.recovery - u.observedMargin, u.days * few(days, model.recovery.fullDays) + u.penalty * recovery);
  return Math.max(u.min, Math.min(u.max, u.base + sleepWidth + recoveryWidth + (subjective ? 0 : u.subjective)));
}

export function estimateCapacity(signals: CapacitySignals | undefined, personal?: Calibration): Capacity {
  const sleep = sleepLoss(signals?.sleep);
  const recovery = recoveryLoss(signals?.recovery);
  const level = signals?.subjective?.level;
  const good = level === "good";
  const mult = level === "tired" || level === "exhausted" ? model.subjective[level] : undefined;
  const ease = signals?.ease ? model.ease : 1;
  const k = sensitivity(personal);
  const short = good ? 0 : sleep?.short ?? 0;
  const debt = (sleep?.debt ?? 0) * (good ? model.debt.keep : 1);
  const irregular = good ? 0 : sleep?.irregular ?? 0;
  const excess = good ? 0 : recovery?.excess ?? 0;
  const cognitive = short * model.short.cognitive + debt * model.debt.cognitive + irregular * model.irregular.cognitive;
  const physical = short * model.short.physical + debt * model.debt.physical;
  const multiplier = (axis: "time" | "cognitive" | "physical", loss: number) =>
    bounded((1 - k * (loss + model.recovery[axis] * excess)) * (mult?.[axis] ?? 1) * ease);

  const basis: Capacity["basis"] = [], missing: Capacity["missing"] = [];
  if (short >= model.short.basis) basis.push("sleep_short");
  if (sleep && sleep.debt >= model.debt.basis) basis.push("sleep_debt");
  if (irregular >= model.irregular.basis) basis.push("sleep_irregular");
  if (excess > 0) basis.push("recovery_low");
  if (mult) basis.push("self_tired");
  if (good) basis.push("self_good");
  if (signals?.ease) basis.push("ease");
  if (!sleep) missing.push("sleep");
  if (!recovery) missing.push("recovery");
  if (!level) missing.push("subjective");
  return {
    version: 1, source: missing.length === 3 && !signals?.ease ? "prior" : "signals",
    time: multiplier("time", cognitive * model.timeShare), cognitive: multiplier("cognitive", cognitive),
    physical: multiplier("physical", physical), basis, missing,
    uncertainty: width(sleep?.nights, recovery?.days, !!level, k * cognitive, k * model.recovery.cognitive * excess),
  };
}

export function projectCapacity(today: Capacity, daysAhead: number, history?: CapacityHistory): Capacity {
  if (daysAhead <= 0) return today;
  if (today.source === "legacy") return legacyCapacity({ rest: "unknown" });
  const { usual, sleep, personal } = history ?? {};
  const loss = sleepLoss(sleep);
  const k = sensitivity(personal);
  const hasDebt = today.basis.includes("sleep_debt");
  const reduced = (1 - today.cognitive) / k;
  const short = loss?.short ?? (today.basis.includes("sleep_short") && !hasDebt ? reduced / model.short.cognitive : 0);
  const debt = loss?.debt ?? (hasDebt ? Math.min(model.debt.max, reduced / model.debt.cognitive) : 0);
  const carryShort = short * (model.short.carry[daysAhead] ?? 0);
  const carryDebt = debt * (model.debt.carry[daysAhead] ?? 0);
  const cognitive = k * (carryShort * model.short.cognitive + carryDebt * model.debt.cognitive);
  const physical = k * (carryShort * model.short.physical + carryDebt * model.debt.physical);
  const basis: Capacity["basis"] = [];
  if (carryShort >= model.short.basis) basis.push("sleep_short");
  if (carryDebt >= model.debt.basis) basis.push("sleep_debt");
  return {
    version: 1, source: "prior", time: bounded((usual?.time ?? 1) - cognitive * model.timeShare),
    cognitive: bounded((usual?.cognitive ?? 1) - cognitive), physical: bounded((usual?.physical ?? 1) - physical),
    uncertainty: Math.min(model.uncertainty.max, today.uncertainty + model.uncertainty.perDay * daysAhead),
    basis, missing: ["sleep", "recovery", "subjective"],
  };
}

export function legacyCapacity({ rest, recoveryLow, ease }: LegacyCapacityInput): Capacity {
  const basis: Capacity["basis"] = [];
  if (rest === "short" || rest === "very_short") basis.push("sleep_short");
  if (recoveryLow) basis.push("recovery_low");
  if (ease) basis.push("ease");
  const adjusted = model.legacy[rest] - (recoveryLow ? model.legacy.recovery : 0);
  const factor = bounded(adjusted * (ease ? model.ease : 1));
  return {
    version: 1, source: "legacy", time: factor, cognitive: factor, physical: factor, uncertainty: 0,
    basis, missing: rest === "unknown" ? ["sleep"] : [],
  };
}
