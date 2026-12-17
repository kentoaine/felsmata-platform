import { capacityFor } from "../src/condition-placement.js";
import { describe, expect, it, vi } from "vitest";
import { butchingCandidates } from "../src/butching.js";
import { allocateDeadlines } from "../src/deadlines.js";
import { addDays, atLocal, localDate, parse } from "../src/time.js";
import type { CalendarEvent, TaskItem } from "../src/types.js";
import { student } from "./fixtures.js";

const at = (day: number, clock: string) => `2026-11-${String(day).padStart(2, "0")}T${clock}:00+09:00`;
const range = (day: number, start: string, end: string) => ({ start: at(day, start), end: at(day, end) });
const afternoons = [3, 4, 5, 6].map(day => range(day, "15:00", "15:40"));
const task = (id: string, remainingActions: number, dueAt = at(6, "17:00")): TaskItem => ({
  id, title: id, remainingActions, dueAt,
});
const meeting: CalendarEvent = { id: "mtg", title: "会議", category: "work", fixed: true, ...range(3, "13:00", "14:00") };

function scenario({
  tasks = [task("r", 5)], events = [], intervals = afternoons, knownThrough = at(7, "00:00"),
  now = at(2, "13:00"), timeZone = "Asia/Tokyo",
}: {
  tasks?: TaskItem[]; events?: CalendarEvent[]; intervals?: typeof afternoons; knownThrough?: string;
  now?: string; timeZone?: string;
} = {}) {
  const date = localDate(parse(now), timeZone);
  const nextWake = atLocal(addDays(date, 1), 8 * 60, timeZone);
  const input = student({ date, now, timeZone, tasks, events, futureAvailability: { intervals, knownThrough } });
  const allocate = (all: TaskItem[]) =>
    allocateDeadlines({ ...input, tasks: all }, [], nextWake, [], tasks, []).allocations;
  return { now: parse(input.now), timeZone: input.timeZone, knownThrough: parse(knownThrough), tasks, events,
    allocations: allocate(tasks), whatIf: vi.fn(allocate) };
}

const reduction = (taskId: string, actionCount: number) => ({ kind: "reduce_scope", taskId, actionCount, resolvesActions: actionCount });
const decline = (event: CalendarEvent, resolvesActions: number) => ({
  kind: "decline_event", eventId: event.id, start: event.start, end: event.end, resolvesActions,
});

describe("butchingCandidates", () => {
  it("B1 offers only the one-action reduction when the next deadline is beyond knownThrough", () => {
    const input = scenario();
    expect(butchingCandidates(input)).toEqual([reduction("r", 1)]);
    expect(input.whatIf).not.toHaveBeenCalled();
  });

  it("B2 offers the first verified extension at the same local time", () => {
    const input = scenario({ intervals: [...afternoons, range(7, "15:00", "15:40")], knownThrough: at(8, "00:00") });
    expect(butchingCandidates(input)).toEqual([
      reduction("r", 1),
      { kind: "extend_deadline", taskId: "r", days: 1, newDueAt: "2026-11-07T17:00:00+09:00", resolvesActions: 1 },
    ]);
    expect(input.whatIf).toHaveBeenCalledTimes(1);
    expect(input.tasks[0]?.dueAt).toBe(at(6, "17:00"));
  });

  it("B2 preserves the wall-clock deadline across the autumn offset change", () => {
    const input = scenario({
      timeZone: "America/New_York", now: "2026-10-30T13:00:00-04:00",
      tasks: [task("r", 1, "2026-10-31T17:00:12.345-04:00")],
      intervals: [{ start: "2026-11-01T16:35:00-05:00", end: "2026-11-01T17:00:00-05:00" }],
      knownThrough: "2026-11-01T17:00:12.345-05:00",
    });
    expect(butchingCandidates(input)).toEqual([
      reduction("r", 1),
      { kind: "extend_deadline", taskId: "r", days: 1, newDueAt: "2026-11-01T17:00:12.345-05:00", resolvesActions: 1 },
    ]);
  });

  it("B2 skips the spring day on which the original wall-clock time does not exist", () => {
    const input = scenario({
      timeZone: "America/New_York", now: "2026-03-06T13:00:00-05:00",
      tasks: [task("r", 1, "2026-03-07T02:30:00-05:00")],
      intervals: [{ start: "2026-03-08T03:00:00-04:00", end: "2026-03-08T03:30:00-04:00" }],
      knownThrough: "2026-03-09T02:30:00-04:00",
    });
    expect(butchingCandidates(input)).toEqual([
      reduction("r", 1),
      { kind: "extend_deadline", taskId: "r", days: 2, newDueAt: "2026-03-09T02:30:00-04:00", resolvesActions: 1 },
    ]);
    expect(input.whatIf).toHaveBeenCalledTimes(1);
  });

  it("B2 stops after six calendar days when only a seventh day would resolve the shortage", () => {
    const input = scenario({
      tasks: [task("r", 1, at(2, "17:00"))],
      intervals: [range(9, "15:00", "16:00")], knownThrough: at(9, "17:00"),
    });
    expect(butchingCandidates(input)).toEqual([reduction("r", 1)]);
    expect(input.whatIf.mock.calls.map(([trial]) => trial[0]?.dueAt)).toEqual([
      at(3, "17:00"), at(4, "17:00"), at(5, "17:00"), at(6, "17:00"), at(7, "17:00"), at(8, "17:00"),
    ]);
  });

  it("B3 caps a one-hour work meeting at the one-action shortage", () => {
    expect(butchingCandidates(scenario({ events: [meeting] }))).toEqual([reduction("r", 1), decline(meeting, 1)]);
  });

  it("標準の日でも、学習した上限まで配分済みなら予定を断る案を出さない", () => {
    const input = scenario({ events: [meeting] });
    const futureCapacity = { ...capacityFor("steady", 60), maxFocusBlocks: 1 };
    expect(butchingCandidates({ ...input, futureCapacity })).toEqual([reduction("r", 1)]);
  });

  it("予定を動かしても他の予定に重なる枠や、個々の締切までに入らない枠は除く", () => {
    const overlap = { ...meeting, id: "class", category: "class" as const, ...range(3, "13:15", "13:45") };
    expect(butchingCandidates(scenario({ events: [meeting, overlap] }))).toEqual([reduction("r", 1)]);
    const input = scenario({ events: [meeting], intervals: [], tasks: [
      task("early", 2, at(3, "13:15")), task("late", 1, at(6, "17:00")),
    ] });
    expect(butchingCandidates(input)).toEqual([reduction("early", 2), reduction("late", 1), decline(meeting, 1)]);
  });

  it("少なめの日に55分空けても休憩を含めて2個は入らない窓を区別する", () => {
    const early = { ...meeting, ...range(2, "14:00", "14:55") };
    const input = scenario({ tasks: [task("r", 2)], intervals: [], events: [early] });
    expect(butchingCandidates(input)).toContainEqual(decline(early, 2));
    expect(butchingCandidates({ ...input, todayCapacity: capacityFor("low", 50) })).toContainEqual(decline(early, 1));
  });

  it.each(["class", "personal", "lab", "unknown", "meal", "commute", "free"] as const)(
    "B4 excludes %s events", category => {
      expect(butchingCandidates(scenario({ events: [{ ...meeting, category }] }))).toEqual([reduction("r", 1)]);
    },
  );

  it("B4 excludes an all-day work event", () => {
    const event = { ...meeting, start: at(3, "00:00"), end: at(4, "00:00"), allDay: true };
    expect(butchingCandidates(scenario({ events: [event] }))).toEqual([reduction("r", 1)]);
  });

  it.each([
    range(2, "12:30", "13:30"), range(2, "13:00", "14:00"),
    range(6, "17:00", "18:00"), range(6, "17:01", "18:00"),
  ])("B5 excludes a meeting starting at $start outside the open window", dates => {
    expect(butchingCandidates(scenario({ events: [{ ...meeting, ...dates }] }))).toEqual([reduction("r", 1)]);
  });

  it("B6 ranks a full four-action reduction before the 60-minute meeting", () => {
    const input = scenario({ tasks: [task("r", 8)], events: [meeting] });
    expect(butchingCandidates(input)).toEqual([reduction("r", 4), decline(meeting, 2)]);
  });

  it("B6 ranks full relief ahead of partial reductions, breaking equal meeting scores by id", () => {
    const first = { ...meeting, id: "a" };
    const last = { ...meeting, id: "z", ...range(3, "14:00", "15:00") };
    const input = scenario({ intervals: [], tasks: [task("big", 1), task("small", 1)], events: [last, first] });
    expect(butchingCandidates(input)).toEqual([
      decline(first, 2), decline(last, 2), reduction("big", 1), reduction("small", 1),
    ]);
  });

  it("B7 clips a 16:30–18:00 meeting to the 17:00 deadline", () => {
    const event = { ...meeting, ...range(6, "16:30", "18:00") };
    const input = scenario({ tasks: [task("r", 8)], events: [event] });
    expect(butchingCandidates(input)).toEqual([reduction("r", 4), decline(event, 1)]);
  });

  it("B7 counts only shortages due after each event starts and discards incomplete slots", () => {
    const early = task("early", 2, at(6, "13:00"));
    const late = task("late", 1, at(6, "17:00"));
    const long = { ...meeting, id: "long", ...range(6, "14:00", "15:00") };
    const brief = { ...meeting, id: "brief", start: "2026-11-06T16:59:30+09:00", end: at(6, "18:00") };
    const input = scenario({ tasks: [early, late], intervals: [], events: [brief, long] });
    expect(butchingCandidates(input)).toEqual([
      reduction("early", 2), reduction("late", 1), decline(long, 1),
    ]);
  });

  it("B8 tries the earliest three short tasks by deadline and id, then returns the first five candidates", () => {
    const tied = at(4, "17:00");
    const tasks = [task("c", 3, tied), task("b", 2, tied), task("a", 2, tied), task("z", 1, at(3, "17:00"))];
    for (const reversed of [false, true]) {
      const input = scenario({ tasks: reversed ? [...tasks].reverse() : tasks, intervals: [range(5, "15:00", "16:00")] });
      if (reversed) input.allocations.reverse();
      expect(butchingCandidates(input)).toEqual([
        reduction("c", 3), reduction("a", 2), reduction("b", 2), reduction("z", 1),
        { kind: "extend_deadline", taskId: "a", days: 1, newDueAt: at(5, "17:00"), resolvesActions: 2 },
      ]);
      const attempts = input.whatIf.mock.calls.map(([trial]) => trial
        .filter(item => item.dueAt !== tasks.find(original => original.id === item.id)?.dueAt)
        .map(item => [item.id, item.dueAt]));
      expect(attempts).toEqual([
        [["z", tied]], [["z", at(5, "17:00")]], [["a", at(5, "17:00")]], [["b", at(5, "17:00")]],
      ]);
    }
  });

  it("B9 rejects an extension that reduces total shortage but takes time from another task", () => {
    const later = at(4, "17:00");
    const input = scenario({
      tasks: [task("a", 2, at(3, "17:00")), task("b", 2, later)],
      intervals: [range(4, "15:00", "16:30")], knownThrough: later,
    });
    expect(input.allocations.map(a => [a.taskId, a.unplacedActions])).toEqual([["a", 2], ["b", 0]]);
    expect(butchingCandidates(input)).toEqual([reduction("a", 2)]);
    expect(input.whatIf).toHaveBeenCalledTimes(1);
    expect(input.whatIf.mock.results[0]?.value).toMatchObject([
      { taskId: "a", unplacedActions: 0 }, { taskId: "b", unplacedActions: 1 },
    ]);
  });

  it("B10 returns no candidates when all assessed tasks fit", () => {
    const input = scenario({
      tasks: [task("r", 4), task("past", 2, at(2, "13:00")), task("unassessed", 4, at(9, "12:00"))],
      events: [meeting],
    });
    expect(butchingCandidates(input)).toEqual([]);
    expect(input.whatIf).not.toHaveBeenCalled();
  });
});
