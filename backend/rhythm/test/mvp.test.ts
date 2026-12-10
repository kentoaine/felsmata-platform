import { describe, expect, it } from "vitest";
import { buildPlan, type CalendarEvent, type SlotChooser, type TaskItem } from "../src/index.js";
import { busyIntervals } from "../src/day.js";
import { MINUTE } from "../src/time.js";
import { student } from "./fixtures.js";

const allDay: CalendarEvent = {
  id: "all-day", title: "終日の予定", start: "2026-11-02T00:00:00+09:00", end: "2026-11-03T00:00:00+09:00",
  allDay: true, category: "unknown", fixed: true,
};
const overlap = (start: string, end: string, from: string, to: string) => Date.parse(start) < Date.parse(to) && Date.parse(end) > Date.parse(from);

describe("calendar occupancy", () => {
  it("blocks fixed all-day travel/work/unknown instead of inventing a break", async () => {
    for (const category of ["personal", "work", "unknown"] as const) {
      const plan = await buildPlan(student({ events: [{ ...allDay, category }] }));
      expect(plan.slots).toHaveLength(0);
      expect(plan.questions?.some(q => q.topic === "calendar")).toBe(true);
      expect(plan.questions?.some(q => q.topic === "meals")).toBe(true);
      expect(plan.anchors.find(a => a.kind === "lunch")?.title).toContain("相談");
    }
  });

  it("leaves an all-day deadline memo available without changing its calendar entry", async () => {
    const deadline = { ...allDay, title: "レポート締切", fixed: false };
    const plan = await buildPlan(student({ events: [deadline] }));
    expect(plan.slots.length).toBeGreaterThan(0);
    expect(plan.questions?.some(q => q.topic === "calendar")).toBe(false);
    expect(deadline.fixed).toBe(false);
  });

  it("blocks events that started on a previous day and honors exclusive end", async () => {
    const spanning = { ...allDay, start: "2026-11-01T00:00:00+09:00", end: "2026-11-04T00:00:00+09:00" };
    expect((await buildPlan(student({ events: [spanning] }))).slots).toHaveLength(0);
    expect(busyIntervals([{ ...spanning, end: "2026-11-02T00:00:00+09:00" }], "2026-11-02", "Asia/Tokyo")).toEqual([]);
    const overnight = { ...allDay, allDay: false, start: "2026-11-01T23:00:00+09:00", end: "2026-11-02T09:00:00+09:00" };
    const busy = busyIntervals([overnight], "2026-11-02", "Asia/Tokyo");
    expect(busy).toEqual([[Date.parse(allDay.start), Date.parse(overnight.end)]]);
  });

  it("uses the real 25-hour local day across autumn DST", () => {
    const event = { ...allDay, start: "2026-11-01T00:00:00-04:00", end: "2026-11-02T00:00:00-05:00" };
    const [interval] = busyIntervals([event], "2026-11-01", "America/New_York");
    expect((interval![1] - interval![0]) / MINUTE).toBe(25 * 60);
  });
});

describe("protected daily routines", () => {
  const at = (clock: string) => `2026-11-02T${clock}:00+09:00`;
  const event = (id: string, start: string, end: string): CalendarEvent => ({
    id, title: "予定", start: at(start), end: at(end), fixed: true, category: "unknown",
  });

  it("reflects a meal time heard in a call rather than inventing an on-time meal", async () => {
    const at = "2026-11-02T13:30:00+09:00";
    const plan = await buildPlan(student({ now: "2026-11-02T14:00:00+09:00", events: [], mealClockMinutes: { lunch: 12 * 60 },
      meals: { lunch: { eaten: true, at } } }));
    expect(plan.anchors.find(anchor => anchor.kind === "lunch")?.at).toBe(at);
    expect(plan.slots.some(slot => overlap(slot.start, slot.end, at, "2026-11-02T14:00:00+09:00"))).toBe(false);
    expect(plan.slots.some(slot => overlap(slot.start, slot.end, "2026-11-02T12:00:00+09:00", "2026-11-02T12:30:00+09:00"))).toBe(true);
    expect(plan.now?.title).not.toBe("昼ごはんを食べよう");
  });

  it("places local meal clocks on the Tokyo plan day beginning at 04:00", async () => {
    const plan = await buildPlan(student({ now: "2026-11-03T03:59:00+09:00",
      mealClockMinutes: { breakfast: 240, lunch: 0, dinner: 239 } }));
    expect(plan.anchors.find(a => a.kind === "breakfast")?.at).toBe("2026-11-02T04:00:00+09:00");
    expect(plan.anchors.find(a => a.kind === "lunch")?.at).toBe("2026-11-03T00:00:00+09:00");
    expect(plan.anchors.find(a => a.kind === "dinner")?.at).toBe("2026-11-03T03:59:00+09:00");
  });

  it("reserves preparation from actual wake to the first fixed event only", async () => {
    const input = student({ now: at("08:20"), tasks: [], mealClockMinutes: { breakfast: 10 * 60 },
      sleep: [{ date: "2026-11-02", start: at("00:20"), end: at("08:20"), source: "call" }],
      events: [event("later", "15:00", "15:30"), event("previous-plan", "01:00", "01:30"),
        { ...event("movable", "06:00", "06:30"), fixed: false }, { ...event("free", "07:00", "07:30"), category: "free" },
        event("first", "09:00", "10:00")] });
    const original = await buildPlan(input);
    const reserved = await buildPlan({ ...input, reserveMorningPrep: true });
    const zero = await buildPlan({ ...input, reserveMorningPrep: true, profile: { ...input.profile, prepMinutes: 0 } });
    expect(original.slots.some(s => overlap(s.start, s.end, at("08:20"), at("09:00")))).toBe(true);
    expect(reserved.anchors.find(a => a.kind === "wake")?.at).toBe(at("08:20"));
    expect(reserved.slots.some(s => overlap(s.start, s.end, at("08:20"), at("09:00")))).toBe(false);
    expect(reserved.slots.some(s => overlap(s.start, s.end, at("14:00"), at("15:00")))).toBe(true);
    expect(zero.slots).toEqual(original.slots);
  });

  it("uses the same Tokyo plan day for waking, breakfast and morning preparation", async () => {
    const input = student({ now: at("04:00"), sleep: [], tasks: [],
      events: [event("night", "01:00", "01:30"), event("morning", "09:00", "10:00")] });
    const original = await buildPlan(input);
    const reserved = await buildPlan({ ...input, reserveMorningPrep: true });
    expect(original.anchors.find(a => a.kind === "wake")?.at).toBe(at("00:00"));
    expect(reserved.anchors.find(a => a.kind === "wake")?.at).toBe(at("07:30"));
    expect(reserved.anchors.find(a => a.kind === "breakfast")?.at).toBe(at("08:00"));
    expect(reserved.slots[0]?.start).toBe(at("07:30"));
    expect(reserved.slots[0]?.end).toBe(at("08:00"));
  });

  it("uses 25 minutes for an unestimated task without refilling completed tasks", async () => {
    const task = { id: "new", title: "メール返信" } as TaskItem;
    const plan = await buildPlan(student({ tasks: [task], sleep: [] }));
    const chosen = plan.slots.flatMap(slot => slot.chosen?.choice === "task" ? [slot.chosen] : []);
    expect(chosen).toHaveLength(1);
    expect((Date.parse(chosen[0]!.end) - Date.parse(chosen[0]!.start)) / MINUTE).toBe(25);
    const completed = await buildPlan(student({ tasks: [{ ...task, remainingMinutes: 0 }] }));
    expect(completed.slots.some(slot => slot.chosen?.choice === "task")).toBe(false);
  });

  it("keeps task allocations outside meals, bathing and sleep even with urgent work", async () => {
    const plan = await buildPlan(student({ tasks: [{ id: "large", title: "長い作業", remainingMinutes: 1000, dueAt: "2026-11-02T23:00:00+09:00" }] }));
    const reservations = plan.anchors.filter(a => ["breakfast", "lunch", "dinner", "bath"].includes(a.kind));
    const durations: Record<string, number> = { breakfast: 20, lunch: 30, dinner: 45, bath: 30 };
    for (const task of plan.slots.flatMap(slot => slot.chosen?.choice === "task" ? [slot.chosen] : [])) {
      expect(Date.parse(task.start)).toBeGreaterThanOrEqual(Date.parse(student().now));
      expect(Date.parse(task.end)).toBeLessThanOrEqual(Date.parse(plan.windDown));
      for (const reserved of reservations) {
        expect(overlap(task.start, task.end, reserved.at, new Date(Date.parse(reserved.at) + durations[reserved.kind]! * MINUTE).toISOString())).toBe(false);
      }
    }
  });

  it("rechecks total remaining work after AI switches several slots to the same task", async () => {
    const chooseTasks: SlotChooser = { choose: async input => input.slots.map(slot => ({ slotId: slot.id, choice: "task" })) };
    const plan = await buildPlan(student({ tasks: [{ id: "one", title: "短い作業", remainingMinutes: 25 }] }), chooseTasks);
    const used = plan.slots.reduce((sum, slot) => sum + (slot.chosen?.choice === "task" ? (Date.parse(slot.chosen.end) - Date.parse(slot.chosen.start)) / MINUTE : 0), 0);
    expect(used).toBe(25);
  });

  it("offers bathing 90–120 minutes before sleep with conditional charging and reattachment", async () => {
    const plan = await buildPlan(student());
    const bath = plan.anchors.find(a => a.kind === "bath")!;
    const lead = (Date.parse(plan.latestBedtime) - Date.parse(bath.at)) / MINUTE;
    expect(lead).toBeGreaterThanOrEqual(90);
    expect(lead).toBeLessThanOrEqual(120);
    expect(plan.anchors.find(a => a.kind === "charge")?.at).toBe(bath.at);
    const reattach = plan.anchors.find(a => a.kind === "reattach")!;
    expect(Date.parse(reattach.at) - Date.parse(bath.at)).toBe(30 * MINUTE);
    expect(plan.questions?.find(q => q.topic === "bathing")?.question.match(/？/g)).toHaveLength(1);
    expect(plan.anchors.find(a => a.kind === "charge")?.title).toContain("必要なら");
  });

  it("asks about bathing rather than placing it inside an appointment", async () => {
    const occupied = { ...allDay, allDay: false, start: "2026-11-02T21:00:00+09:00", end: "2026-11-03T00:00:00+09:00", category: "work" as const };
    const plan = await buildPlan(student({ events: [...student().events, occupied] }));
    expect(plan.anchors.some(a => a.kind === "bath")).toBe(false);
    expect(plan.questions?.find(q => q.topic === "bathing")?.question).toContain("重なっています");
  });
});

describe("freshness and movement", () => {
  it("does not treat yesterday's sleep as last night after a fresh sync", async () => {
    const plan = await buildPlan(student({ healthObservedAt: student().now, sleep: student().sleep.filter(s => s.date !== student().date) }));
    expect(plan.contextFreshness?.sleep).toBe("stale");
    expect(plan.sleepDebtMinutes).toBe(0);
    expect(plan.questions?.some(q => q.topic === "sleep")).toBe(true);
    expect(plan.slots.flatMap(s => s.candidates).some(c => c.choice === "nap")).toBe(false);
  });

  it("rejects a mislabeled old night and a future waking time", async () => {
    const badNight = { ...student().sleep[0]!, end: "2026-10-31T07:00:00+09:00", start: "2026-10-31T01:00:00+09:00" };
    const futureNight = { ...student().sleep[0]!, end: "2026-11-02T16:00:00+09:00" };
    for (const record of [badNight, futureNight]) {
      expect((await buildPlan(student({ sleep: [record] }))).contextFreshness?.sleep).toBe("stale");
    }
  });

  it("uses fresh weather, but asks before relying on stale weather", async () => {
    const rested = student().sleep.map(s => ({ ...s, asleepMinutes: 460 }));
    const weather = { observedAt: student().now, locationObservedAt: student().now, temperatureC: 36, weatherCode: 0 };
    const fresh = await buildPlan(student({ sleep: rested, weather }));
    expect(fresh.contextFreshness?.weather).toBe("fresh");
    expect(fresh.slots.flatMap(s => s.candidates).filter(c => c.choice === "walk").every(c => c.title.includes("室内"))).toBe(true);
    const stale = await buildPlan(student({ sleep: rested, weather: { ...weather, observedAt: "2026-11-01T12:00:00+09:00" } }));
    expect(stale.contextFreshness?.weather).toBe("stale");
    expect(stale.questions?.some(q => q.topic === "weather")).toBe(true);
    expect(stale.slots.flatMap(s => s.candidates).filter(c => c.choice === "walk").every(c => c.reason.includes("未確認"))).toBe(true);
  });

  it("retains evening options while shortening movement after a short night", async () => {
    const plan = await buildPlan(student({ now: "2026-11-02T19:30:00+09:00" }));
    const walks = plan.slots.flatMap(s => s.candidates).filter(c => c.choice === "walk");
    expect(walks.length).toBeGreaterThan(0);
    expect(walks.every(c => (Date.parse(c.end) - Date.parse(c.start)) / MINUTE === 10)).toBe(true);
    expect(walks.every(c => Date.parse(c.end) <= Date.parse(plan.windDown))).toBe(true);
  });
});
