import { describe, expect, it } from "vitest";
import { capacityFor, buildPlan, futureWorkday, type RhythmInput, type SlotChooser } from "../src/index.js";
import { student } from "./fixtures.js";

const at = (day: number, clock: string) => "2026-11-" + String(day).padStart(2, "0") + "T" + clock + ":00+09:00";
const range = (day: number, start: string, end: string) => ({ start: at(day, start), end: at(day, end) });
const chooseWork: SlotChooser = { choose: async ({ slots }) => slots.map(s => ({ slotId: s.id, choice: "task" })) };
function input(overrides: Partial<RhythmInput> = {}): RhythmInput {
  return student({ now: at(2, "13:00"), sleep: [], events: [],
    tasks: [{ id: "r", title: "レポート", remainingActions: 5, dueAt: at(6, "17:00") }],
    futureAvailability: { knownThrough: at(7, "00:00"), intervals: [3, 4, 5, 6].map(d => range(d, "15:00", "15:30")) },
    ...overrides });
}

describe("deadline allocation in the published daily plan", () => {
  it("先の日の予定がなくても、候補の選び直し後に今日の上限を超えない", async () => {
    const request = input({ todayCapacity: { ...capacityFor("steady", 60), maxFocusBlocks: 1 },
      futureAvailability: undefined, now: at(2, "09:00"), tasks: [{ id: "a", title: "資料", remainingActions: 8 }] });
    const plan = await buildPlan(request, chooseWork);
    expect(plan.slots.filter(slot => slot.chosen?.taskId === "a")).toHaveLength(1);
  });

  it("spreads 5 actions across five days and gives the published action the same reason", async () => {
    const plan = await buildPlan(input(), chooseWork);
    const [allocation] = plan.deadlineAllocations!;
    expect(allocation).toMatchObject({ todayActions: 1, horizonComplete: true, unplacedActions: 0 });
    expect(allocation!.days.map(d => d.actionCount)).toEqual([1, 1, 1, 1, 1]);
    const task = plan.slots.flatMap(s => s.chosen?.taskId === "r" ? [s.chosen] : []);
    expect(task).toHaveLength(1);
    expect(task[0]!.reason).toBe(allocation!.reason);
    expect(plan.now).toMatchObject({ kind: "task", reason: allocation!.reason });
    expect(allocation!.reason).toContain("今日は1個");
    expect(allocation!.reason).toContain("11/6 17:00");
  });

  it("only counts whole actions before the exact deadline and never reserves a shared interval twice", async () => {
    const busy = { id: "full", title: "予定", ...range(2, "00:00", "23:59"), category: "lab" as const, fixed: true };
    const future = range(3, "09:00", "09:40");
    const plan = await buildPlan(input({ events: [busy],
      tasks: [
        { id: "low", title: "後", remainingActions: 2, dueAt: at(3, "09:30"), priority: 3 },
        { id: "high", title: "先", remainingActions: 1, dueAt: at(3, "09:30"), priority: 1 },
        { id: "last", title: "次", remainingActions: 1, dueAt: at(3, "09:40") }],
      futureAvailability: { knownThrough: at(4, "00:00"), intervals: [future, future] } }));
    expect(plan.deadlineAllocations!.map(a => [a.taskId, a.days[0]?.actionCount, a.unplacedActions]))
      .toEqual([["high", 1, 0], ["low", undefined, 2], ["last", undefined, 1]]);
    expect(plan.deadlineAllocations![1]!.reason).toContain("あと2個入りません");
    expect(plan.deadlineAllocations![1]?.competingWork).toEqual([{ taskId: "high", actionCount: 1 }]);
    expect(plan.deadlineAllocations![1]?.provisional).toBe(false);
    expect(plan.deadlineAllocations![0]?.competingWork).toBeUndefined();
  });

  it("keeps accepted moves and task-specific cancelled time out of competing work", async () => {
    const options = input({ now: at(2, "23:59"), tasks: [
      { id: "pinned", title: "確定済み", remainingActions: 1, dueAt: at(3, "09:25") },
      { id: "peer", title: "他の課題", remainingActions: 1, dueAt: at(3, "09:55") },
      { id: "short", title: "足りない課題", remainingActions: 3, dueAt: at(3, "10:00") },
    ], futureAvailability: { knownThrough: at(3, "10:00"), intervals: [range(3, "09:00", "10:00")],
      reserved: [{ taskId: "pinned", ...range(3, "09:00", "09:25") }],
      excluded: [{ taskId: "short", ...range(3, "09:20", "09:30") }] } });
    let short = (await buildPlan(options)).deadlineAllocations!.find(a => a.taskId === "short");
    expect(short?.competingWork).toEqual([{ taskId: "peer", actionCount: 1 }]);
    const shortened = { ...options, tasks: options.tasks.filter(t => t.id !== "peer") };
    const replanned = (await buildPlan(shortened)).deadlineAllocations!.find(a => a.taskId === "short");
    expect(replanned!.unplacedActions).toBeLessThan(short!.unplacedActions);
    options.tasks[2]!.provisional = true;
    short = (await buildPlan(options)).deadlineAllocations!.find(a => a.taskId === "short");
    expect(short?.provisional).toBe(true);
    expect(short?.competingWork).toBeUndefined();
    options.tasks[2]!.provisional = false;
    options.futureAvailability!.knownThrough = at(3, "09:55");
    expect((await buildPlan(options)).deadlineAllocations!.find(a => a.taskId === "short")?.competingWork).toBeUndefined();
  });

  it("excludes already elapsed time and distinguishes missing future days from a confirmed shortage", async () => {
    const plan = await buildPlan(input({ now: at(2, "13:02"), tasks: [
      { id: "late", title: "期限超過", dueAt: at(2, "12:59"), remainingActions: 1 },
      { id: "soon", title: "今日", dueAt: at(2, "13:17"), remainingActions: 2 },
      { id: "next", title: "後日", dueAt: at(6, "17:00"), remainingActions: 5, provisional: true }],
      futureAvailability: { knownThrough: at(3, "00:00"), intervals: [range(3, "09:00", "10:00")] } }), chooseWork);
    const [late, soon, next] = plan.deadlineAllocations!;
    expect(late).toMatchObject({ todayActions: 0, unplacedActions: 1 });
    expect(soon).toMatchObject({ todayActions: 0, unplacedActions: 2, horizonComplete: true });
    expect(next).toMatchObject({ todayActions: 1, unplacedActions: 4, horizonComplete: false });
    expect(next!.reason).toContain("一部未確認");
    expect(next!.reason).toContain("仮の案");
    expect(next!.reason).not.toContain("入りません");
    expect(plan.slots.find(s => s.chosen?.taskId === "soon")?.chosen).toBeUndefined();
  });

  it("uses actual AI rest choices when reconciling remaining work with known future capacity", async () => {
    const rest: SlotChooser = { choose: async ({ slots }) => slots.map(s => ({ slotId: s.id, choice: "walk" })) };
    const plan = await buildPlan(input(), rest);
    expect(plan.deadlineAllocations![0]).toMatchObject({ todayActions: 0, unplacedActions: 1,
      days: [3, 4, 5, 6].map(d => ({ date: at(d, "00:00").slice(0, 10), actionCount: 1 })) });
    expect(plan.slots.some(s => s.chosen?.taskId === "r")).toBe(false);
  });

  it.each([
    { zone: "America/Santiago", date: "2026-09-04", now: "2026-09-04T23:59:00-04:00",
      start: "2026-09-05T23:35:00-04:00", end: "2026-09-06T01:25:00-03:00",
      days: [{ date: "2026-09-05", actionCount: 1 }, { date: "2026-09-06", actionCount: 1 }] },
    { zone: "Pacific/Apia", date: "2011-12-27", now: "2011-12-27T23:59:00-10:00",
      start: "2011-12-29T23:35:00-10:00", end: "2011-12-31T00:25:00+14:00",
      days: [{ date: "2011-12-29", actionCount: 1 }, { date: "2011-12-31", actionCount: 1 }] },
  ])("splits real elapsed time across skipped midnight in $zone", async ({ zone, date, now, start, end, days }) => {
    const remaining = days.reduce((sum, day) => sum + day.actionCount, 0);
    const plan = await buildPlan(input({ date, now, timeZone: zone,
      tasks: [{ id: "r", title: "課題", remainingActions: remaining, dueAt: end }],
      futureAvailability: { knownThrough: end, intervals: [{ start, end }] } }));
    expect(plan.deadlineAllocations![0]).toMatchObject({ todayActions: 0, unplacedActions: 0, days });
  });

  it("clips a known future interval at the next wake and coverage end, excluding a five-minute fragment", async () => {
    const plan = await buildPlan(input({ now: at(2, "23:59"), profile: { ...student().profile, fixedWakeMinute: 9 * 60 },
      tasks: [{ id: "r", title: "課題", remainingActions: 1, dueAt: at(3, "09:05") }],
      futureAvailability: { knownThrough: at(3, "09:05"), intervals: [range(3, "05:00", "11:00")] } }));
    expect(plan.deadlineAllocations![0]).toMatchObject({ todayActions: 0, unplacedActions: 1, horizonComplete: true, days: [] });
  });

  it("accounts once for today's accepted move and future moves and respects cancelled intervals", async () => {
    const later = { taskId: "r", ...range(3, "15:00", "15:30") };
    const adjustment = { targetId: "accepted", taskId: "r", kind: "task" as const, action: "move" as const,
      originalStart: at(2, "13:00"), originalEnd: at(2, "13:30"), ...range(2, "15:00", "15:30") };
    const i = input({ tasks: [{ id: "r", title: "レポート", dueAt: at(4, "17:00"), remainingActions: 3 }],
      adjustments: [adjustment, adjustment],
      futureAvailability: { knownThrough: at(5, "00:00"), intervals: [later, range(4, "15:00", "16:00")],
        reserved: [later, later], excluded: [{ taskId: "r", ...range(4, "15:30", "16:00") }] } });
    const plan = await buildPlan(i, chooseWork);
    expect(plan.deadlineAllocations![0]).toMatchObject({ todayActions: 1, unplacedActions: 0 });
    expect(plan.deadlineAllocations![0]!.days.map(d => d.actionCount)).toEqual([1, 1, 1]);
    expect(plan.slots.filter(s => s.chosen?.taskId === "r").map(s => s.targetId)).toEqual(["accepted"]);
    const futureDay = futureWorkday(i);
    expect(futureDay.reserved).toEqual([{ taskId: "r", ...range(2, "15:00", "15:30") }]);
    expect(futureDay.intervals.every(r => r.end <= at(2, "15:00") || at(2, "15:30") <= r.start)).toBe(true);
    expect(i.tasks[0]?.remainingActions).toBe(3);
  });
});

describe("today work limit", () => {
  const today = (limit?: number) => input({ now: at(2, "13:00"), todayCapacity: limit === undefined ? undefined : { ...capacityFor(null, null), maxFocusBlocks: limit },
    events: [{ id: "busy", title: "予定", ...range(2, "16:00", "19:00"), category: "lab", fixed: true }],
    tasks: [{ id: "r", title: "レポート", remainingActions: 8, dueAt: at(3, "17:00") }],
    futureAvailability: { knownThrough: at(4, "00:00"), intervals: [range(3, "09:00", "10:00")] } });

  it("does not change the allocation without a limit", async () => {
    const plan = await buildPlan(today(), chooseWork);
    const same = await buildPlan({ ...today(), todayCapacity: undefined }, chooseWork);
    expect(same.deadlineAllocations).toEqual(plan.deadlineAllocations);
    expect(plan.deadlineAllocations![0]!.todayActions).toBe(6);
  });

  it("cuts today's free time from the front so the allocation stays within it and the overflow moves on", async () => {
    const [allocation] = (await buildPlan(today(4), chooseWork)).deadlineAllocations!;
    expect(allocation).toMatchObject({ todayActions: 4, unplacedActions: 2 });
    expect(allocation!.days).toEqual([{ date: "2026-11-02", actionCount: 4 }, { date: "2026-11-03", actionCount: 2 }]);
  });

  it("allows no work today at a limit of zero", async () => {
    const [allocation] = (await buildPlan(today(0), chooseWork)).deadlineAllocations!;
    expect(allocation).toMatchObject({ todayActions: 0, unplacedActions: 6 });
  });
});
