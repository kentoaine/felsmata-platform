import { describe, expect, it } from "vitest";
import { buildPlan, futureWorkday, planAdjustmentConflicts } from "../src/index.js";
import type { CalendarEvent, PlanAdjustment } from "../src/types.js";
import { student } from "./fixtures.js";

const at = (time: string, date = "2026-11-02") => `${date}T${time}:00+09:00`;
const event = (title: string, start: string, end: string): CalendarEvent =>
  ({ id: title, title, start: at(start), end: at(end), fixed: true, category: "personal" });
const overlaps = (slots: { start: string; end: string }[], start: string, end: string) =>
  slots.some(slot => Date.parse(slot.start) < Date.parse(at(end)) && Date.parse(slot.end) > Date.parse(at(start)));
const pin: PlanAdjustment = { targetId: "p", taskId: "t1", kind: "task", action: "move",
  originalStart: at("09:00"), originalEnd: at("09:20"), start: at("17:20"), end: at("17:40") };

describe("dated calendar constraints for work", () => {
  it("reserves the trip between different venues before allocating or accepting a moved task", async () => {
    const first = { ...event("実習", "14:00", "15:00"), location: "A" };
    const second = { ...event("打ち合わせ", "17:45", "18:45"), location: "B", travelBeforeMinutes: 30 };
    const input = student({ now: at("08:30"), events: [second, first], adjustments: [pin] });
    expect(planAdjustmentConflicts(input, pin)).toBe(true);
    expect(planAdjustmentConflicts(input, { ...pin, kind: "walk", taskId: undefined })).toBe(true);
    expect((await buildPlan(input)).slots.some(slot => slot.targetId === pin.targetId)).toBe(false);
    const future = futureWorkday({ ...input, adjustments: [] });
    expect(overlaps(future.intervals, "17:00", "17:15")).toBe(true);
    expect(overlaps(future.intervals, "17:15", "17:45")).toBe(false);
    expect(planAdjustmentConflicts({ ...input, events: [first, { ...second, location: "A" }] }, pin)).toBe(false);
    const unknownDuration = futureWorkday({ ...input, adjustments: [], events: [first, { ...second, travelBeforeMinutes: undefined }] });
    expect(overlaps(unknownDuration.intervals, "15:00", "17:45")).toBe(false);
  });

  it("takes the departure venue from the commitment that ends last when a call is nested inside it", () => {
    const onsite = { ...event("実習", "14:00", "17:00"), location: "A" };
    const call = event("通話", "15:30", "15:50");
    const next = { ...event("打ち合わせ", "17:45", "18:45"), location: "B", travelBeforeMinutes: 30 };
    for (const events of [[onsite, call, next], [next, call, onsite]]) {
      const input = student({ now: at("13:00"), events });
      expect(planAdjustmentConflicts(input, pin)).toBe(true);
      expect(overlaps(futureWorkday(input).intervals, "17:15", "17:45")).toBe(false);
    }
  });

  it("protects a dated shift, the following childcare and then 30 available minutes for recovery", async () => {
    const shift = event("日勤", "09:00", "17:00");
    const care = event("子どもの迎え", "17:00", "17:20");
    const input = student({ now: at("08:30"), events: [care, shift], adjustments: [pin] });
    expect(planAdjustmentConflicts(input, pin)).toBe(true);
    expect(overlaps((await buildPlan(input)).slots, "09:00", "17:50")).toBe(false);
    const future = futureWorkday({ ...input, adjustments: [] });
    expect(overlaps(future.intervals, "09:00", "17:50")).toBe(false);
    expect(overlaps(future.intervals, "17:50", "18:10")).toBe(true);
    expect(planAdjustmentConflicts({ ...input, events: [care, { ...shift, category: "work", title: "会議" }] }, pin)).toBe(false);
  });

  it("carries the remainder of recovery after a night shift and morning commute into the workday", () => {
    const shift = { ...event("夜勤", "22:00", "07:00"), start: at("22:00", "2026-11-01") };
    const commute = { ...event("通勤", "07:00", "08:00"), category: "commute" as const };
    const input = student({ events: [shift, commute], wakeOverrides: [{ date: "2026-11-02", wakeMinute: 450 }], sleep: [] });
    const future = futureWorkday(input);
    expect(overlaps(future.intervals, "08:00", "08:30")).toBe(false);
    expect(overlaps(future.intervals, "09:00", "10:00")).toBe(true);
    const next = futureWorkday({ ...input, date: "2026-11-03", now: at("00:00", "2026-11-03") });
    expect(next.intervals.length).toBeGreaterThan(0);
  });

  it("honours a dated day off, keeping all-day deadline memos and explicitly free events available", async () => {
    const marker = { ...event("有給休暇", "00:00", "00:00"), end: at("00:00", "2026-11-03"), allDay: true, fixed: false };
    const input = student({ now: at("08:30"), events: [marker] });
    expect(planAdjustmentConflicts({ ...input, events: [{ ...marker, title: "振替休日" }] }, pin)).toBe(true);
    expect(overlaps((await buildPlan(input)).slots, "00:00", "23:59")).toBe(false);
    expect(overlaps(futureWorkday(input).intervals, "00:00", "23:59")).toBe(false);
    expect(planAdjustmentConflicts(input, pin)).toBe(true);
    for (const other of [{ ...marker, category: "free" as const }, { ...marker, title: "提出期限" }]) {
      expect(overlaps(futureWorkday({ ...input, events: [other] }).intervals, "09:00", "18:00")).toBe(true);
    }
    const tomorrow = futureWorkday({ ...input, date: "2026-11-03", now: at("00:00", "2026-11-03") });
    expect(tomorrow.intervals.length).toBeGreaterThan(0);
  });
});
