import { describe, expect, it } from "vitest";
import { weatherFreshness } from "../src/freshness.js";
import { buildPlan } from "../src/plan.js";
import { student } from "./fixtures.js";

const input = student();
const now = Date.parse(input.now);
const at = (age: number) => new Date(now - age).toISOString();
const weather = { observedAt: input.now, locationObservedAt: input.now, weatherCode: 61, temperatureC: 18 };

describe("weather and location freshness", () => {
  it.each(["observedAt", "locationObservedAt"] as const)("requires %s within the same two-hour and clock-skew limits", (field) => {
    for (const age of [0, 2 * 3600000, -5 * 60000]) {
      expect(weatherFreshness({ ...input, weather: { ...weather, [field]: at(age) } })).toBe("fresh");
    }
    for (const age of [2 * 3600000 + 1, -5 * 60000 - 1]) {
      expect(weatherFreshness({ ...input, weather: { ...weather, [field]: at(age) } })).toBe("stale");
    }
    expect(weatherFreshness({ ...input, weather: { ...weather, [field]: "invalid" } })).toBe("stale");
  });

  it("keeps a missing location unknown, including old payloads with current weather", () => {
    expect(weatherFreshness({ ...input, weather: undefined })).toBe("missing");
    expect(weatherFreshness({ ...input, weather: { observedAt: input.now, weatherCode: 61 } })).toBe("missing");
    expect(weatherFreshness({ ...input, weather: { ...weather, observedAt: "" } })).toBe("missing");
  });

  it.each([undefined, at(2 * 3600000 + 1), at(-5 * 60000 - 1)])("asks about the current weather when the place is not current: %s", async (locationObservedAt) => {
    const original = { ...weather, locationObservedAt };
    const plan = await buildPlan({ ...input, weather: original });
    expect(plan.contextFreshness?.weather).toBe(locationObservedAt ? "stale" : "missing");
    expect(plan.questions?.some((q) => q.topic === "weather")).toBe(true);
    const walks = plan.slots.flatMap((s) => s.candidates).filter((c) => c.choice === "walk");
    expect(walks.length).toBeGreaterThan(0);
    // A stale location cannot make a fresh rain reading an asserted current indoor/outdoor reason.
    expect(walks.every((w) => !w.reason.includes("今の天候"))).toBe(true);
    expect(original).toEqual({ ...weather, locationObservedAt });
  });
});
