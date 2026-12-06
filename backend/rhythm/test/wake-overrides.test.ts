import { describe, expect, it } from "vitest";
import { buildPlan, planAdjustmentConflicts } from "../src/index.js";
import { DEFAULT_PROFILE, sleepWindow, wakeTime } from "../src/sleep.js";
import { MINUTE, iso } from "../src/time.js";
import type { PlanAdjustment, RhythmInput } from "../src/types.js";
import { student } from "./fixtures.js";

const at = (time: string, date = "2026-11-02") => `${date}T${time}:00+09:00`;
function day(overrides: Partial<RhythmInput> = {}): RhythmInput {
  return student({ events: [], tasks: [], profile: { ...DEFAULT_PROFILE, sleepNeedMinutes: 480,
    sleepGoalConfirmed: true, fixedWakeMinute: 7 * 60 + 30 }, ...overrides });
}
function pin(kind: "wake" | "sleep", time: string): PlanAdjustment {
  return { targetId: `${kind}-pin`, kind, action: "move", originalStart: at(kind === "wake" ? "07:30" : "23:15"), start: at(time) };
}

describe("one-date wake intentions", () => {
  it("keeps an exact override ahead of routine/history and works backwards through the preceding evening", async () => {
    const input = day({ wakeOverrides: [{ date: "2026-11-03", wakeMinute: 6 * 60 + 7 }] });
    const original = structuredClone(input);
    const plan = await buildPlan(input);
    expect(plan.wakeTomorrow).toBe(at("06:07", "2026-11-03"));
    expect(plan.latestBedtime).toBe(at("21:45"));
    expect(plan.anchors.find((anchor) => anchor.kind === "dinner")?.at).toBe(at("18:45"));
    expect(plan.anchors.find((anchor) => anchor.kind === "bath")?.at).toBe(at("19:45"));
    expect(plan.sleepPlanning).toMatchObject({ wakeSource: "confirmed", needsReplanning: false });
    expect(input).toEqual(original);
    const nextDay = await buildPlan({ ...input, date: "2026-11-03", now: at("12:00", "2026-11-03"), sleep: [] });
    expect(nextDay.anchors.find((anchor) => anchor.kind === "wake")?.at).toBe(at("06:07", "2026-11-03"));
    expect(nextDay.wakeTomorrow).toBe(at("07:30", "2026-11-04"));
  });

  it("does not pull an explicit wake earlier to fit a commitment, including preparation-only collisions", async () => {
    const event = { id: "early", title: "合成の予定", start: at("08:30", "2026-11-03"), end: at("10:00", "2026-11-03"), category: "work" as const, fixed: true };
    const input = day({ events: [event], wakeOverrides: [{ date: "2026-11-03", wakeMinute: 8 * 60 }], adjustments: [pin("sleep", "22:00")] });
    const plan = await buildPlan(input);
    expect(plan.wakeTomorrow).toBe(at("08:00", "2026-11-03"));
    expect(plan.latestBedtime).toBe(at("22:00"));
    expect(plan.sleepPlanning).toMatchObject({ needsReplanning: true, conflictingEventIds: ["early"] });
    expect(plan.questions?.some((question) => question.question.includes("8:00のまま") && question.question.includes("準備時間"))).toBe(true);
    expect(plan.questions?.some((question) => question.question.includes("からの睡眠と予定が重なっています"))).toBe(false);
    const earlierEvent = await buildPlan({ ...input, events: [{ ...event, start: at("07:00", "2026-11-03") }] });
    expect(earlierEvent.wakeTomorrow).toBe(at("08:00", "2026-11-03"));
    expect(earlierEvent.sleepPlanning?.needsReplanning).toBe(true);
  });

  it("keeps enough preparation at the exact boundary and ignores a non-blocking all-day deadline", async () => {
    const plan = await buildPlan(day({ wakeOverrides: [{ date: "2026-11-03", wakeMinute: 8 * 60 }], events: [
      { id: "meeting", title: "合成の予定", start: at("09:00", "2026-11-03"), end: at("10:00", "2026-11-03"), category: "work", fixed: true },
      { id: "deadline", title: "締切", start: at("00:00", "2026-11-03"), end: at("00:00", "2026-11-04"), category: "unknown", fixed: false, allDay: true },
    ] }));
    expect(plan.wakeTomorrow).toBe(at("08:00", "2026-11-03"));
    expect(plan.sleepPlanning?.needsReplanning).toBe(false);
  });

  it("shows an actual wake ahead of an override and a stale wake pin without changing either input", async () => {
    const input = day({ wakeOverrides: [{ date: "2026-11-02", wakeMinute: 6 * 60 }], adjustments: [pin("wake", "08:00")] });
    const plan = await buildPlan(input);
    expect(plan.anchors.find((anchor) => anchor.kind === "wake")).toMatchObject({ at: at("07:20") });
    expect(plan.anchors.find((anchor) => anchor.kind === "wake")?.targetId).toBeUndefined();
    expect(plan.questions?.some((question) => question.question.includes("8:00の「起床」") && question.question.includes("両立しなく"))).toBe(true);
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(input.sleep[0]!.end).toBe(at("07:20"));
    expect(input.wakeOverrides?.[0]?.wakeMinute).toBe(360);
    const cancelled = await buildPlan({ ...input, adjustments: [{ ...pin("wake", "08:00"), action: "cancel", start: undefined }] });
    expect(cancelled.anchors.find((anchor) => anchor.kind === "wake")?.at).toBe(at("07:20"));
  });

  it("preserves a dated wake over a conflicting wake pin and checks new moves before accepting them", async () => {
    const input = day({ now: at("05:00"), sleep: [], wakeOverrides: [{ date: "2026-11-02", wakeMinute: 7 * 60 }] });
    const adjustment = pin("wake", "08:00");
    expect(planAdjustmentConflicts(input, adjustment)).toBe(true);
    const plan = await buildPlan({ ...input, adjustments: [adjustment] });
    expect(plan.anchors.find((anchor) => anchor.kind === "wake")?.at).toBe(at("07:00"));
    expect(plan.anchors.find((anchor) => anchor.kind === "wake")?.targetId).toBeUndefined();
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(plan.questions?.some((question) => question.question.includes("8:00の「起床」"))).toBe(true);
    expect(planAdjustmentConflicts(input, pin("wake", "07:00"))).toBe(false);
  });

  it("does not erase an existing sleep pin conflict or allocate work into the newly required sleep window", async () => {
    const adjustment = pin("sleep", "23:00");
    const input = day({ wakeOverrides: [{ date: "2026-11-03", wakeMinute: 6 * 60 }], adjustments: [adjustment],
      tasks: [{ id: "task", title: "合成タスク", remainingMinutes: 180 }] });
    expect(planAdjustmentConflicts({ ...input, adjustments: [] }, adjustment)).toBe(true);
    const plan = await buildPlan(input);
    expect(plan.wakeTomorrow).toBe(at("06:00", "2026-11-03"));
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(plan.anchors.some((anchor) => anchor.kind === "sleep")).toBe(false);
    expect(plan.questions?.some((question) => question.question.includes("23:00の「就寝」"))).toBe(true);
    expect(plan.slots.every((slot) => Date.parse(slot.end) <= Date.parse(at("20:15")))).toBe(true);
    expect(input.adjustments).toEqual([adjustment]);
  });

  it("retains a midnight wake and local dates across a fall daylight-saving transition", () => {
    expect(iso(wakeTime(day({ wakeOverrides: [{ date: "2026-11-03", wakeMinute: 0 }] }), "2026-11-03"), "Asia/Tokyo"))
      .toBe(at("00:00", "2026-11-03"));
    const input = day({ date: "2026-10-31", now: "2026-10-31T12:00:00-04:00", timeZone: "America/New_York", sleep: [],
      wakeOverrides: [{ date: "2026-11-01", wakeMinute: 7 * 60 + 5 }] });
    const result = sleepWindow(input);
    expect(iso(result.wakeTomorrow, input.timeZone)).toBe("2026-11-01T07:05:00-05:00");
    expect((result.wakeTomorrow - result.latestBedtime) / MINUTE).toBe(500);
  });

  it("asks when the requested local clock time does not exist instead of treating its normalization as confirmed", async () => {
    const plan = await buildPlan(day({ date: "2026-03-07", now: "2026-03-07T12:00:00-05:00", timeZone: "America/New_York", sleep: [],
      wakeOverrides: [{ date: "2026-03-08", wakeMinute: 2 * 60 + 30 }] }));
    expect(plan.wakeTomorrow).toBe("2026-03-08T07:30:00-04:00");
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(plan.questions?.some((question) => question.question.includes("2:30") && question.question.includes("存在しません"))).toBe(true);
  });

  it("does not apply malformed clocks or an override belonging to another civil date", () => {
    for (const wakeMinute of [-1, 1440, 1.5, Number.NaN]) {
      expect(iso(wakeTime(day({ wakeOverrides: [{ date: "2026-11-03", wakeMinute }] }), "2026-11-03"), "Asia/Tokyo"))
        .toBe(at("07:30", "2026-11-03"));
    }
    expect(iso(wakeTime(day({ wakeOverrides: [{ date: "2026-11-04", wakeMinute: 6 * 60 }] }), "2026-11-03"), "Asia/Tokyo"))
      .toBe(at("07:30", "2026-11-03"));
  });
});
