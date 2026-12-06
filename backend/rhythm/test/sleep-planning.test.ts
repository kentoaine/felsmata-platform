import { describe, expect, it } from "vitest";
import { buildPlan } from "../src/plan.js";
import { clockMedian, recentSleep, sleepBaseline, sleepWindow, wakeTime, DEFAULT_PROFILE } from "../src/sleep.js";
import { MINUTE, iso } from "../src/time.js";
import { student } from "./fixtures.js";
import type { CalendarEvent, SleepRecord } from "../src/types.js";
const zone = "Asia/Tokyo";
const night = (date: string, start: string, end: string, source: SleepRecord["source"] = "wearable"): SleepRecord => ({date, start, end, source});
const busy = (start: string, end: string, id = "busy"): CalendarEvent => ({id, title: "合成の予定", start, end, category: "work", fixed: true});

describe("observed rhythm is not the required sleep duration", () => {
  it("uses circular clock medians across midnight instead of inventing noon", () => {
    expect(clockMedian([23 * 60 + 50, 10])).toBe(0);
    expect(clockMedian([23 * 60 + 50, 10, 20])).toBe(10);
  });
  it("bounds 14 nights, deduplicates dates, prioritizes wearable and never zero-fills missing nights", () => {
    const input = student();
    input.sleep.push({ ...input.sleep[0]!, source: "call", asleepMinutes: 1 });
    input.sleep.push(night("2026-10-19", "2026-10-18T23:00:00+09:00", "2026-10-19T07:00:00+09:00"));
    input.sleep.push(night("2026-11-03", "2026-11-02T23:00:00+09:00", "2026-11-03T07:00:00+09:00"));
    input.sleep.push(night("2026-10-29", "invalid", "2026-10-29T07:00:00+09:00"));
    expect(recentSleep(input)).toHaveLength(4);
    expect(sleepBaseline(input)).toMatchObject({ observedNights: 4, missingNights: 10, bedtimeMinute: 25, wakeMinute: 450, sleepMinutes: 430 });
    expect(sleepBaseline(student({ sleep: input.sleep.slice(0, 2) }))).toMatchObject({ observedNights: 2, missingNights: 12, bedtimeMinute: null, wakeMinute: null, sleepMinutes: null });
  });
  it("keeps confirmed adult need separate from short baseline and marks unconfirmed targets provisional", async () => {
    const short = student().sleep.map((r) => ({ ...r, start: new Date(Date.parse(r.end) - 5 * 60 * MINUTE).toISOString(), asleepMinutes: 300 }));
    const profile = { ...DEFAULT_PROFILE, sleepNeedMinutes: 480, sleepGoalConfirmed: true, fixedWakeMinute: 7 * 60 };
    const plan = await buildPlan(student({ sleep: short, profile }));
    expect(plan.sleepPlanning).toMatchObject({ goalMinutes: 480, goalConfirmed: true, baseline: { sleepMinutes: 300 } });
    expect(Date.parse(plan.wakeTomorrow) - Date.parse(plan.latestBedtime)).toBeGreaterThanOrEqual(495 * MINUTE);
    const provisional = await buildPlan(student({ profile: { ...profile, sleepGoalConfirmed: false } }));
    expect(provisional.anchors.find((a) => a.kind === "sleep")?.title).toContain("仮案");
    expect(provisional.questions?.some((q) => q.question.includes("睡眠目標はまだ仮置き"))).toBe(true);
  });
  it("accepts minute rounding but rejects impossible or future sleep duration", () => {
    const rounded = night("2026-11-02", "2026-11-01T23:00:30+09:00", "2026-11-02T07:00:00+09:00");
    expect(recentSleep(student({sleep:[{...rounded, asleepMinutes:480}]}))).toHaveLength(1);
    expect(recentSleep(student({sleep:[{...rounded, asleepMinutes:481}]}))).toHaveLength(0);
    expect(recentSleep(student({sleep:[{...rounded, end:"2026-11-02T16:00:00+09:00"}]}))).toHaveLength(0);
  });
});

describe("work backwards without sacrificing protected routines", () => {
  it("uses an early commitment for wake, sleep, dinner and bathing in that order", async () => {
    const early = busy("2026-11-03T07:00:00+09:00", "2026-11-03T08:00:00+09:00");
    const plan = await buildPlan(student({ events:[early], profile:{...DEFAULT_PROFILE,sleepNeedMinutes:480,sleepGoalConfirmed:true} }));
    expect(plan.wakeTomorrow).toBe("2026-11-03T06:00:00+09:00");
    expect(plan.latestBedtime).toBe("2026-11-02T21:45:00+09:00");
    expect(plan.anchors.find((a) => a.kind === "dinner")?.at).toBe("2026-11-02T18:45:00+09:00");
    expect(Date.parse(plan.latestBedtime)-Date.parse(plan.anchors.find((a) => a.kind === "bath")!.at)).toBe(120*MINUTE);
    expect(plan.sleepPlanning).toMatchObject({wakeSource:"schedule",bedtimeAdvanceMinutes:160});
  });
  it("uses preferred later bedtime within drift, otherwise asks rather than reducing sleep", async () => {
    const input = student({events:[], profile:{...DEFAULT_PROFILE, preferredBedtimeMinute:30, sleepGoalConfirmed:true}});
    expect(iso(wakeTime(input,"2026-11-03"),zone)).toBe("2026-11-03T08:15:00+09:00");
    const fixed = await buildPlan({...input, profile:{...input.profile,fixedWakeMinute:7*60, sleepNeedMinutes:480}});
    expect(fixed.latestBedtime).toBe("2026-11-02T22:45:00+09:00");
    expect(fixed.sleepPlanning?.preferredBedtimeConflict).toBe(true);
    expect(fixed.questions?.some(q=>q.topic==="sleep" && q.question.includes("22:45"))).toBe(true);
  });
  it("detects overnight and all-day busy collisions without shortening or delaying sleep", async () => {
    const input=student({events:[busy("2026-11-02T22:00:00+09:00","2026-11-03T01:00:00+09:00")],now:"2026-11-02T23:50:00+09:00"});
    const plan=await buildPlan(input);
    expect(plan.sleepPlanning).toMatchObject({needsReplanning:true,conflictingEventIds:["busy"]});
    expect(plan.latestBedtime).toBe("2026-11-02T23:45:00+09:00");
    expect(plan.now?.title).toBe("就寝と予定の調整を相談");
    const allDay=await buildPlan(student({events:[{...busy("2026-11-02T00:00:00+09:00","2026-11-04T00:00:00+09:00"),allDay:true}]}));
    expect(allDay.sleepPlanning?.needsReplanning).toBe(true);
    expect(allDay.slots).toEqual([]);
  });
  it("finds a nearby full dinner slot, preserves actual meals, and asks when none exists", async () => {
    const input=student({events:[busy("2026-11-02T20:00:00+09:00","2026-11-02T21:30:00+09:00")],tasks:[]});
    const plan=await buildPlan(input);
    expect(plan.anchors.find(a=>a.kind==="dinner")?.at).toBe("2026-11-02T19:15:00+09:00");
    const blocked=await buildPlan({...input,events:[busy("2026-11-02T16:00:00+09:00","2026-11-02T23:00:00+09:00")]});
    expect(blocked.anchors.find(a=>a.kind==="dinner")?.title).toContain("相談");
    expect(blocked.sleepPlanning?.needsReplanning).toBe(true);
    expect(blocked.latestBedtime).toBe(plan.latestBedtime);
    const actual="2026-11-02T22:00:00+09:00";
    const reported=await buildPlan({...input,meals:{dinner:{eaten:true,at:actual}}});
    expect(reported.anchors.find(a=>a.kind==="dinner")?.at).toBe(actual);
  });
  it("keeps sleep opportunity in elapsed time across a daylight-saving transition", () => {
    const input=student({date:"2026-10-31",now:"2026-10-31T14:00:00-04:00",timeZone:"America/New_York",sleep:[],events:[],
      profile:{...DEFAULT_PROFILE,fixedWakeMinute:7*60,sleepNeedMinutes:480,sleepGoalConfirmed:true}});
    const window=sleepWindow(input);
    expect((window.wakeTomorrow-window.latestBedtime)/MINUTE).toBe(495);
    expect(iso(window.wakeTomorrow,input.timeZone)).toBe("2026-11-01T07:00:00-05:00");
  });
  it("does not lose after-midnight commitments when a late dinner belongs to the next calendar day", async () => {
    const event = { ...busy("2026-11-03T00:00:00+09:00", "2026-11-03T01:00:00+09:00"), fixed: false };
    const plan = await buildPlan(student({ events: [event], profile: { ...DEFAULT_PROFILE, fixedWakeMinute: 11 * 60 }, tasks: [] }));
    const dinner = Date.parse(plan.anchors.find(a => a.kind === "dinner")!.at);
    expect(plan.latestBedtime).toBe("2026-11-03T03:15:00+09:00");
    expect(dinner + 45 * MINUTE <= Date.parse(event.start) || dinner >= Date.parse(event.end)).toBe(true);
    expect(plan.sleepPlanning?.needsReplanning).toBe(false);
  });
});
