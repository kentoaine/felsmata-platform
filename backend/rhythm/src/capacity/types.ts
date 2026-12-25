export interface CapacitySignals {
  version: 1;
  sleep?: { lastNight?: number; debt?: number; regularity?: number; nights: number };
  recovery?: { hrv?: number; restingHeartRate?: number; days: number };
  subjective?: { level: "good" | "usual" | "tired" | "exhausted"; at: string };
  ease?: boolean;
}

export interface Capacity {
  version: 1;
  time: number;
  cognitive: number;
  physical: number;
  uncertainty: number;
  basis: ("sleep_short" | "sleep_debt" | "sleep_irregular" | "recovery_low" | "self_tired" | "self_good" | "ease")[];
  missing: ("sleep" | "recovery" | "subjective")[];
  source: "signals" | "legacy" | "prior";
}

export interface Calibration { sensitivity: number }

export interface CapacityHistory {
  usual?: Pick<Capacity, "time" | "cognitive" | "physical">;
  /** ほかの要因による減点と区別するための、今日の睡眠負債の点数。 */
  debt?: number;
  personal?: Calibration;
}

export interface LegacyCapacityInput {
  rest: "usual" | "short" | "very_short" | "unknown";
  recoveryLow?: boolean;
  ease?: boolean;
}
