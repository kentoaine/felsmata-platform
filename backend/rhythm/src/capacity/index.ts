import type { Calibration, Capacity, CapacityHistory, CapacitySignals, LegacyCapacityInput } from "./types.js";

export type { Calibration, Capacity, CapacityHistory, CapacitySignals, LegacyCapacityInput } from "./types.js";

// 文献が示すのは関連の向き。作業量への換算と幅は製品上の初期値。
const model = {
  usual: 60, floor: 0.45, sensitivity: { min: 0.5, max: 1.5 },
  sleep: {
    lastNight: 0.36, debt: 0.24, regularity: 0.09, time: 0.5, physical: 0.25,
    nights: 7, goodDebt: 0.5, carry: [0, 0.5, 0.25],
  },
  recovery: { minimumDays: 2, fullDays: 28, margin: 0.5 * 15, time: 0.12, cognitive: 0.06, physical: 0.3 },
  subjective: {
    tired: { time: 0.2, cognitive: 0.25, physical: 0.1 },
    exhausted: { time: 0.4, cognitive: 0.5, physical: 0.3 },
  },
  ease: 0.8,
  uncertainty: { prior: 0.25, sleep: 0.1, recovery: 0.05, subjective: 0.05 },
  legacy: { usual: 1, short: 0.8, very_short: 0.63, unknown: 0.75, recovery: 0.1 },
} as const;

const bounded = (n: number) => Math.max(model.floor, Math.min(1, n));
const sensitivity = (personal?: Calibration) =>
  Math.max(model.sensitivity.min, Math.min(model.sensitivity.max, personal?.sensitivity ?? 1));

function deficit(score?: number, margin = 0) {
  const threshold = model.usual - margin;
  return Math.max(0, threshold - (score ?? model.usual)) / threshold;
}

function debtEffect(score: number | undefined, good: boolean, personal?: Calibration) {
  return deficit(score) * model.sleep.debt * sensitivity(personal) * (good ? model.sleep.goodDebt : 1);
}

function confidence(signals: CapacitySignals | undefined) {
  const { sleep, recovery, subjective } = signals ?? {};
  const missing: Capacity["missing"] = [];
  const weights = model.uncertainty;
  let width = weights.prior;
  const sleepCount = [sleep?.lastNight, sleep?.debt, sleep?.regularity].filter(s => s !== undefined).length;
  const recoveryCount = [recovery?.hrv, recovery?.restingHeartRate].filter(s => s !== undefined).length;
  if (sleep && sleepCount) width -= weights.sleep * (sleepCount / 3) * (sleep.nights < model.sleep.nights ? 0.5 : 1);
  else missing.push("sleep");
  if (recovery && recovery.days >= model.recovery.minimumDays && recoveryCount) {
    width -= weights.recovery * (recoveryCount / 2) * Math.min(1, recovery.days / model.recovery.fullDays);
  } else missing.push("recovery");
  if (subjective) width -= weights.subjective;
  else missing.push("subjective");
  return { missing, uncertainty: Math.round(width * 10_000) / 10_000 };
}

export function estimateCapacity(signals: CapacitySignals | undefined, personal?: Calibration): Capacity {
  const { sleep, recovery, subjective, ease } = signals ?? {};
  const { missing, uncertainty } = confidence(signals);
  const basis: Capacity["basis"] = [];
  const level = subjective?.level;
  const good = level === "good";
  const tired = level === "tired" || level === "exhausted" ? model.subjective[level] : undefined;
  const scale = sensitivity(personal);
  const recent = good ? 0 : deficit(sleep?.lastNight) * model.sleep.lastNight;
  const irregular = good ? 0 : deficit(sleep?.regularity) * model.sleep.regularity;
  const debt = debtEffect(sleep?.debt, good, personal);
  const loss = debt + (recent + irregular) * scale;
  const low = !good && recovery && !missing.includes("recovery")
    ? Math.max(deficit(recovery.hrv, model.recovery.margin), deficit(recovery.restingHeartRate, model.recovery.margin)) * scale : 0;
  if (recent) basis.push("sleep_short");
  if (debt) basis.push("sleep_debt");
  if (irregular) basis.push("sleep_irregular");
  if (low) basis.push("recovery_low");
  if (tired) basis.push("self_tired");
  if (good) basis.push("self_good");
  if (ease) basis.push("ease");
  const multiplier = (axis: "time" | "cognitive" | "physical", sleepEffect: number) =>
    bounded((1 - sleepEffect - low * model.recovery[axis] - (tired?.[axis] ?? 0)) * (ease ? model.ease : 1));
  return {
    version: 1, source: missing.length === 3 && !ease ? "prior" : "signals",
    time: multiplier("time", loss * model.sleep.time), cognitive: multiplier("cognitive", loss),
    physical: multiplier("physical", loss * model.sleep.physical), uncertainty, basis, missing,
  };
}

export function projectCapacity(today: Capacity, daysAhead: number, history?: CapacityHistory): Capacity {
  if (daysAhead <= 0) return today;
  if (today.source === "legacy") return legacyCapacity({ rest: "unknown" });
  const carry = model.sleep.carry[daysAhead] ?? 0;
  const debt = history?.debt === undefined
    ? Math.min(1 - today.cognitive, model.sleep.debt * sensitivity(history?.personal))
    : debtEffect(history.debt, today.basis.includes("self_good"), history.personal);
  const loss = today.basis.includes("sleep_debt") ? debt * carry : 0;
  const usual = history?.usual;
  return {
    version: 1, source: "prior", time: bounded((usual?.time ?? 1) - loss * model.sleep.time),
    cognitive: bounded((usual?.cognitive ?? 1) - loss), physical: bounded((usual?.physical ?? 1) - loss * model.sleep.physical),
    uncertainty: model.uncertainty.prior, basis: loss ? ["sleep_debt"] : [], missing: ["sleep", "recovery", "subjective"],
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
