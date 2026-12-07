import { median } from "./time.js";

const MIN_BASELINE_DAYS = 7;
const MIN_CAPACITY_PERCENT = 60;
const SLEEP = { shortMinutes: 60, veryShortMinutes: 120, shortPenalty: 10, veryShortPenalty: 20 };
const HRV = { lowRatio: 0.85, veryLowRatio: 0.70, lowPenalty: 5, veryLowPenalty: 10 };
const RESTING_HR = { highBpmDelta: 5, veryHighBpmDelta: 10, highPenalty: 5, veryHighPenalty: 10 };
const SELF_RATING = { minimum: 1, tired: 4, veryTired: 5, tiredPenalty: 10, veryTiredPenalty: 20 };

interface DailySignal {
  today: number | null;
  /** 前日までの13日以内の日次値。 */
  baseline: number[];
}

export interface ConditionSignals {
  /** 日次 HRV（SDNN、ms）。 */
  hrv: DailySignal;
  /** 安静時心拍（bpm）。 */
  restingHr: DailySignal;
  /** 計画日に本人が答えた疲れ・眠気の大きい方（1〜5）。 */
  selfRating: number | null;
  /**
   * いま端末が「ふだんと違う」と判定している体のサイン。端末の境界（HRV は中央値の70%未満、
   * 心拍は安静時+25以上）は日次の「大きく外れた」段階より厳しいので、同じ減点を使う。
   */
  bodySign?: BodySign[];
}

export type BodySign = "hrv_low" | "heart_rate_high";

export interface ConditionInput extends ConditionSignals {
  /** 昨夜の目標に対する睡眠不足（分）。未確認なら null。 */
  sleepDebtMinutes: number | null;
}

export type ConditionBasis = "sleep_short" | "hrv_below_usual" | "resting_hr_above_usual" | "self_report_tired";
export type ConditionMissing = "sleep" | "hrv" | "resting_hr";

export interface ConditionCapacity {
  factor: number;
  basis: ConditionBasis[];
  missing: ConditionMissing[];
  selfReported: boolean;
}

function comparableReading({ today, baseline }: DailySignal) {
  if (today === null || !Number.isFinite(today) || today <= 0 || baseline.length < MIN_BASELINE_DAYS) return null;
  const usual = median(baseline);
  if (usual === null || !Number.isFinite(usual) || usual <= 0) return null;
  return { today, usual };
}

export function conditionCapacity({ sleepDebtMinutes, selfRating, hrv, restingHr, bodySign = [] }: ConditionInput): ConditionCapacity {
  const basis: ConditionBasis[] = [];
  const missing: ConditionMissing[] = [];
  let sleepPenalty = 0;
  if (sleepDebtMinutes === null) missing.push("sleep");
  else if (sleepDebtMinutes >= SLEEP.veryShortMinutes) sleepPenalty = SLEEP.veryShortPenalty;
  else if (sleepDebtMinutes >= SLEEP.shortMinutes) sleepPenalty = SLEEP.shortPenalty;
  if (sleepPenalty > 0) basis.push("sleep_short");

  const hrvReading = comparableReading(hrv);
  const restingHrReading = comparableReading(restingHr);
  if (!hrvReading) missing.push("hrv");
  if (!restingHrReading) missing.push("resting_hr");

  const selfReported = selfRating !== null && Number.isInteger(selfRating)
    && selfRating >= SELF_RATING.minimum && selfRating <= SELF_RATING.veryTired;
  let bodyPenalty = 0;
  if (selfReported) {
    if (selfRating === SELF_RATING.veryTired) bodyPenalty = SELF_RATING.veryTiredPenalty;
    else if (selfRating === SELF_RATING.tired) bodyPenalty = SELF_RATING.tiredPenalty;
    if (bodyPenalty > 0) basis.push("self_report_tired");
  } else {
    let hrvPenalty = bodySign.includes("hrv_low") ? HRV.veryLowPenalty : 0;
    if (hrvReading && hrvPenalty === 0) {
      const ratio = hrvReading.today / hrvReading.usual;
      if (ratio <= HRV.veryLowRatio) hrvPenalty = HRV.veryLowPenalty;
      else if (ratio <= HRV.lowRatio) hrvPenalty = HRV.lowPenalty;
    }
    let restingHrPenalty = bodySign.includes("heart_rate_high") ? RESTING_HR.veryHighPenalty : 0;
    if (restingHrReading && restingHrPenalty === 0) {
      const delta = restingHrReading.today - restingHrReading.usual;
      if (delta >= RESTING_HR.veryHighBpmDelta) restingHrPenalty = RESTING_HR.veryHighPenalty;
      else if (delta >= RESTING_HR.highBpmDelta) restingHrPenalty = RESTING_HR.highPenalty;
    }
    if (hrvPenalty > 0) basis.push("hrv_below_usual");
    if (restingHrPenalty > 0) basis.push("resting_hr_above_usual");
    bodyPenalty = Math.max(hrvPenalty, restingHrPenalty);
  }

  const factor = Math.max(MIN_CAPACITY_PERCENT, 100 - sleepPenalty - bodyPenalty) / 100;
  return { factor, basis, missing, selfReported };
}
