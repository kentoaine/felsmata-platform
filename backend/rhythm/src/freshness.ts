import { lastNight } from "./sleep.js";
import { MINUTE, parse } from "./time.js";
import type { DataFreshness, RhythmInput } from "./types.js";

/** 鮮度は観測時刻で判定する。再取得・同期しただけで古い値を新しくしない。 */
export function weatherFreshness(input: RhythmInput): DataFreshness {
  if (!input.weather?.observedAt || !input.weather.locationObservedAt) return "missing";
  // Fresh weather at a stale place is not evidence of the user's current weather.
  // Keep the two original timestamps rather than relabeling either as the other.
  const ages = [input.weather.observedAt, input.weather.locationObservedAt]
    .map((time) => parse(input.now) - Date.parse(time));
  return ages.every((age) => Number.isFinite(age) && age >= -5 * MINUTE && age <= 2 * 60 * MINUTE)
    ? "fresh" : "stale";
}

export function sleepFreshness(input: RhythmInput): DataFreshness {
  if (lastNight(input)) return "fresh";
  return input.sleep.length ? "stale" : "missing";
}
