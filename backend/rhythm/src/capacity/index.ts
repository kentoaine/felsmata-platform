import { model } from "./model.js";
import type { Calibration, Capacity, CapacityHistory, CapacitySignals, LegacyCapacityInput } from "./types.js";

export type { Calibration, Capacity, CapacityHistory, CapacitySignals, LegacyCapacityInput } from "./types.js";

const bounded = (n: number) => Math.max(model.floor, Math.min(model.ceiling, n));
const belowUsual = (score?: number) => Math.max(0, model.usual - (score ?? model.usual));

function sleepLoss(sleep: CapacitySignals["sleep"], good: boolean) {
  if (!sleep || (sleep.lastNight ?? sleep.debt ?? sleep.regularity) === undefined) return;
  const shortPoints = belowUsual(sleep.lastNight);
  const weekPoints = belowUsual(sleep.debt) * (model.short.points / model.debt.points);
  const debtExcluding = (points: number) => Math.min(model.debt.max, Math.max(0, weekPoints - points) / model.short.points);
  const acutePoints = Math.max(0, shortPoints - (good ? model.short.goodCredit * model.short.points : 0));
  const carry = shortPoints > 0 || weekPoints > 0
    ? { shortHours: shortPoints / model.short.points, priorDebtHours: debtExcluding(shortPoints) } : undefined;
  const irregular = Math.min(model.irregular.max, belowUsual(sleep.regularity) / model.irregular.points);
  return { short: acutePoints / model.short.points, debt: debtExcluding(acutePoints), irregular, nights: sleep.nights, carry };
}

function recoveryLoss(recovery: CapacitySignals["recovery"]) {
  const { points, minimumDays, fullDays, margin, max, hrvOnly } = model.recovery;
  if (!recovery || recovery.days < minimumDays) return;
  const { hrv, restingHeartRate, days } = recovery;
  if (hrv === undefined && restingHeartRate === undefined) return;
  const h = belowUsual(hrv) / points;
  const r = belowUsual(restingHeartRate) / points;
  const change = hrv === undefined ? r : restingHeartRate === undefined ? hrvOnly * h : (h + r) / 2;
  const weight = Math.min(1, (days - minimumDays) / (fullDays - minimumDays));
  return { excess: weight * Math.min(max, Math.max(0, change - margin)), weight };
}

function width(nights: number | undefined, recoveryWeight: number, subjective: boolean, sleep: number, recovery: number) {
  const u = model.uncertainty;
  const few = (count: number, target: number) => Math.max(0, target - count) / target;
  // 値のある軸の幅は、その軸が欠けたときの幅を超えない。
  const sleepWidth = nights === undefined ? u.sleep
    : Math.min(u.sleep - u.observedMargin, u.nights * few(nights, model.nights) + u.penalty * sleep);
  const recoveryWidth = recoveryWeight === 0 ? u.recovery
    : Math.min(u.recovery - u.observedMargin, u.recovery * (1 - recoveryWeight) + u.penalty * recovery);
  return Math.max(u.min, Math.min(u.max, u.base + sleepWidth + recoveryWidth + (subjective ? 0 : u.subjective)));
}

export function estimateCapacity(signals: CapacitySignals | undefined, personal: Calibration = model.calibration): Capacity {
  const level = signals?.subjective?.level;
  const good = level === "good";
  const sleep = sleepLoss(signals?.sleep, good);
  const recovery = recoveryLoss(signals?.recovery);
  const mult = level === "tired" || level === "exhausted" ? model.subjective[level] : undefined;
  const ease = signals?.ease ? model.ease : 1;
  const k = personal.sensitivity;
  const short = sleep?.short ?? 0;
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
    ...(sleep?.carry ? { carry: sleep.carry } : {}),
    uncertainty: width(sleep?.nights, recovery?.weight ?? 0, !!level, k * cognitive, k * model.recovery.cognitive * excess),
  };
}

export function summarizeCapacity({ time, cognitive, physical, uncertainty, basis, missing }: Capacity) {
  const minimum = Math.min(time, cognitive, physical);
  const level = minimum <= model.summary.low ? "low" : minimum === 1 && basis.includes("self_good") ? "good" : "steady";
  return { level, basis, missing, uncertain: uncertainty >= model.summary.uncertain } as const;
}

export function projectCapacity(today: Capacity, daysAhead: number, history?: CapacityHistory): Capacity {
  if (daysAhead <= 0) return today;
  if (today.source === "legacy") return legacyCapacity({ rest: "unknown" });
  const { usual, personal = model.calibration } = history ?? {};
  const k = personal.sensitivity;
  const { shortHours = 0, priorDebtHours = 0 } = today.carry ?? {};
  const debtShare = model.debt.carry[daysAhead] ?? 0;
  const carryShort = shortHours * (model.short.carry[daysAhead] ?? 0);
  const carryDebt = priorDebtHours * debtShare;
  const totalPoints = shortHours * model.short.points + priorDebtHours * model.short.points;
  const allAsDebt = totalPoints / model.short.points * debtShare;
  const loss = (axis: "cognitive" | "physical") => k * Math.max(
    carryShort * model.short[axis] + carryDebt * model.debt[axis], allAsDebt * model.debt[axis],
  );
  const cognitive = loss("cognitive");
  const physical = loss("physical");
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
