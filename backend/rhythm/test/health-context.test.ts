import { expect, it } from "vitest";
import { buildPlan } from "../src/plan.js";
import { DEFAULT_PROFILE, wakeTime } from "../src/sleep.js";
import { student } from "./fixtures.js";

it("preserves an explicitly agreed wake time over the observed median and drift", () => {
  const input = student({ profile: { ...DEFAULT_PROFILE, fixedWakeMinute: 7 * 60 + 17 }, events: [] });
  expect(new Date(wakeTime(input, "2026-11-03")).toISOString()).toBe("2026-11-02T22:17:00.000Z");
  input.events = [{ id: "early", title: "早朝の予定", start: "2026-11-03T07:30:00+09:00", end: "2026-11-03T08:00:00+09:00", category: "work", fixed: true }];
  expect(new Date(wakeTime(input, "2026-11-03")).toISOString()).toBe("2026-11-02T21:30:00.000Z");
});

it("only fresh achieved activity changes movement candidates; stale or missing totals do not", async () => {
  const input = student({ sleep: [], tasks: [], events: [] });
  const achieved = await buildPlan({ ...input, activity: { status: "fresh", goalStatus: "met" } });
  const stale = await buildPlan({ ...input, activity: { status: "stale", goalStatus: "met" } });
  const durations = (plan: typeof achieved) => plan.slots.flatMap((s) => s.candidates)
    .filter((c) => c.choice === "walk").map((c) => (Date.parse(c.end) - Date.parse(c.start)) / 60000);
  expect(durations(achieved).length).toBeGreaterThan(0);
  expect(new Set(durations(achieved))).toEqual(new Set([10]));
  expect(new Set(durations(stale))).toEqual(new Set([20]));
});
