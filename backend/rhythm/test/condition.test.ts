import { describe, expect, it } from "vitest";
import { conditionCapacity, type ConditionInput } from "../src/condition.js";

const hrvBaseline = [50, 52, 48, 51, 49, 50, 53];
const restingHrBaseline = [58, 60, 59, 61, 60, 62, 60];
const missingInput: ConditionInput = {
  sleepDebtMinutes: null,
  hrv: { today: null, baseline: [] },
  restingHr: { today: null, baseline: [] },
  selfRating: null,
};

describe("conditionCapacity", () => {
  it("C1 reports all missing signals and keeps full capacity", () => {
    expect(conditionCapacity(missingInput)).toEqual({
      factor: 1, basis: [], missing: ["sleep", "hrv", "resting_hr"], selfReported: false,
    });
  });

  it.each([
    { minutes: 59, factor: 1, basis: [] },
    { minutes: 60, factor: 0.9, basis: ["sleep_short"] },
    { minutes: 119, factor: 0.9, basis: ["sleep_short"] },
    { minutes: 120, factor: 0.8, basis: ["sleep_short"] },
    { minutes: 300, factor: 0.8, basis: ["sleep_short"] },
  ])("C2 rates $minutes minutes of sleep debt", ({ minutes, factor, basis }) => {
    expect(conditionCapacity({ ...missingInput, sleepDebtMinutes: minutes })).toEqual({
      factor, basis, missing: ["hrv", "resting_hr"], selfReported: false,
    });
  });

  it.each([
    { today: 43, factor: 1, basis: [] },
    { today: 42.5, factor: 0.95, basis: ["hrv_below_usual"] },
    { today: 35.5, factor: 0.95, basis: ["hrv_below_usual"] },
    { today: 35, factor: 0.9, basis: ["hrv_below_usual"] },
  ])("C3 compares HRV $today with the baseline median", ({ today, factor, basis }) => {
    expect(conditionCapacity({ ...missingInput, hrv: { today, baseline: hrvBaseline } })).toEqual({
      factor, basis, missing: ["sleep", "resting_hr"], selfReported: false,
    });
  });

  it.each([
    { today: 64, factor: 1, basis: [] },
    { today: 65, factor: 0.95, basis: ["resting_hr_above_usual"] },
    { today: 69, factor: 0.95, basis: ["resting_hr_above_usual"] },
    { today: 70, factor: 0.9, basis: ["resting_hr_above_usual"] },
  ])("C4 compares resting heart rate $today with the baseline median", ({ today, factor, basis }) => {
    expect(conditionCapacity({ ...missingInput, restingHr: { today, baseline: restingHrBaseline } })).toEqual({
      factor, basis, missing: ["sleep", "hrv"], selfReported: false,
    });
  });

  it.each([
    { hrv: 35, restingHr: 70 },
    { hrv: 42.5, restingHr: 70 },
    { hrv: 35, restingHr: 65 },
  ])("C5 takes the larger penalty for HRV $hrv and resting heart rate $restingHr", ({ hrv, restingHr }) => {
    const result = conditionCapacity({
      ...missingInput, hrv: { today: hrv, baseline: hrvBaseline },
      restingHr: { today: restingHr, baseline: restingHrBaseline },
    });
    expect(result.factor).toBe(0.9);
    expect([...result.basis].sort()).toEqual(["hrv_below_usual", "resting_hr_above_usual"]);
  });

  it("C6 gives a self-rating of two priority over low HRV", () => {
    const result = conditionCapacity({ ...missingInput, selfRating: 2, hrv: { today: 35, baseline: hrvBaseline } });
    expect(result).toMatchObject({ factor: 1, basis: [], selfReported: true });
  });

  it("C7 reduces capacity for a self-rating of four", () => {
    expect(conditionCapacity({ ...missingInput, selfRating: 4 })).toMatchObject({
      factor: 0.9, basis: ["self_report_tired"], selfReported: true,
    });
  });

  it.each([null, 35])("C7 reaches the floor with a rating of five, 120 minutes of sleep debt and HRV %s", today => {
    const result = conditionCapacity({
      ...missingInput, selfRating: 5, sleepDebtMinutes: 120, hrv: { today, baseline: hrvBaseline },
    });
    expect(result.factor).toBe(0.6);
    expect(result.selfReported).toBe(true);
    expect([...result.basis].sort()).toEqual(["self_report_tired", "sleep_short"]);
  });

  it("C12 sizes the day by the device's current sign even before a daily baseline exists", () => {
    expect(conditionCapacity({ ...missingInput, bodySign: ["hrv_low"] })).toMatchObject({ factor: 0.9, basis: ["hrv_below_usual"] });
    expect(conditionCapacity({ ...missingInput, bodySign: ["heart_rate_high"] }))
      .toMatchObject({ factor: 0.9, basis: ["resting_hr_above_usual"] });
    expect(conditionCapacity({ ...missingInput, sleepDebtMinutes: 60, bodySign: ["hrv_low", "heart_rate_high"] }))
      .toMatchObject({ factor: 0.8, basis: ["sleep_short", "hrv_below_usual", "resting_hr_above_usual"] });
  });

  it("C13 lets what the person said outrank the device's current sign", () => {
    expect(conditionCapacity({ ...missingInput, selfRating: 2, bodySign: ["hrv_low"] })).toMatchObject({ factor: 1, basis: [] });
  });

  it("C8 marks HRV missing with only six baseline days", () => {
    const result = conditionCapacity({
      ...missingInput, sleepDebtMinutes: 0, hrv: { today: 35, baseline: hrvBaseline.slice(0, 6) },
      restingHr: { today: 60, baseline: restingHrBaseline },
    });
    expect(result).toEqual({ factor: 1, basis: [], missing: ["hrv"], selfReported: false });
  });

  const zeros = [0, 0, 0, 0, 0, 0, 0];
  it.each([
    { reason: "zero medians", hrv: { today: 35, baseline: zeros }, restingHr: { today: 70, baseline: zeros } },
    { reason: "NaN readings", hrv: { today: NaN, baseline: hrvBaseline }, restingHr: { today: NaN, baseline: restingHrBaseline } },
    { reason: "negative readings", hrv: { today: -1, baseline: hrvBaseline }, restingHr: { today: -1, baseline: restingHrBaseline } },
  ])("C9 marks both heart signals missing for $reason", ({ hrv, restingHr }) => {
    expect(conditionCapacity({ ...missingInput, sleepDebtMinutes: 0, hrv, restingHr })).toEqual({
      factor: 1, basis: [], missing: ["hrv", "resting_hr"], selfReported: false,
    });
  });

  it.each([0, 6, 3.5])("C10 falls back to HRV for invalid self-rating %s", selfRating => {
    const result = conditionCapacity({ ...missingInput, selfRating, hrv: { today: 35, baseline: hrvBaseline } });
    expect(result).toMatchObject({ selfReported: false, factor: 0.9, basis: ["hrv_below_usual"] });
  });

  it("C11 reduces capacity by five percent when HRV falls from 48 to 36", () => {
    const result = conditionCapacity({ ...missingInput, hrv: { today: 36, baseline: [48, 48, 48, 48, 48, 48, 48] } });
    expect(result).toMatchObject({ factor: 0.95, basis: ["hrv_below_usual"] });
  });
});
