import { describe, expect, it } from "vitest";
import { buildPlan, planAdjustmentConflicts } from "../src/index.js";
import { DEFAULT_PROFILE } from "../src/sleep.js";
import type { ActionKind, PlanAdjustment, RhythmInput, RhythmPlan, SlotCandidate, SlotChooser } from "../src/types.js";

const at = (time: string, date = "2026-11-02") => `${date}T${time}:00+09:00`;
const minutes = (candidate: SlotCandidate) => (Date.parse(candidate.end) - Date.parse(candidate.start)) / 60_000;
const chosen = (plan: RhythmPlan) => plan.slots.flatMap((slot) => slot.chosen ? [slot.chosen] : []);
const taskMinutes = (plan: RhythmPlan) => chosen(plan).filter((candidate) => candidate.choice === "task").reduce((n, c) => n + minutes(c), 0);
const taskChooser: SlotChooser = { async choose(input) {
  return input.slots.flatMap((slot) => slot.candidates.some((c) => c.choice === "task") ? [{ slotId: slot.id, choice: "task" as const }] : []);
} };
function day(overrides: Partial<RhythmInput> = {}): RhythmInput {
  return { date: "2026-11-02", timeZone: "Asia/Tokyo", now: at("08:20"), profile: { ...DEFAULT_PROFILE },
    sleep: [{ date: "2026-11-02", start: at("23:30", "2026-11-01"), end: at("07:30"), source: "wearable" }],
    events: [
      { id: "class", title: "授業", start: at("10:00"), end: at("11:00"), category: "class", fixed: true },
      { id: "work", title: "作業予定", start: at("14:00"), end: at("15:00"), category: "work", fixed: true },
      { id: "meeting", title: "会議", start: at("18:00"), end: at("19:00"), category: "work", fixed: true },
    ], tasks: [{ id: "report", title: "レポート", dueAt: at("18:00"), remainingMinutes: 200 }], meals: {}, ...overrides };
}
function move(kind: ActionKind, original: string, start: string, end?: string, originalEnd?: string): PlanAdjustment {
  return { targetId: `${kind}-target`, kind, originalStart: at(original), action: "move", start: at(start),
    ...(kind === "task" ? { taskId: "report" } : {}), ...(end ? { end: at(end) } : {}), ...(originalEnd ? { originalEnd: at(originalEnd) } : {}) };
}
function overlaps(aStart: string, aEnd: string, bStart: string, bEnd: string) {
  return Date.parse(aStart) < Date.parse(bEnd) && Date.parse(aEnd) > Date.parse(bStart);
}

describe("dated plan moves and allocation accounting", () => {
  it("reserves a moved task before AI allocation, preserves its identity and factual input", async () => {
    const adjustment = move("task", "08:20", "17:00", "17:50", "09:10");
    const input = day({ adjustments: [adjustment] });
    const before = structuredClone(input);
    expect(planAdjustmentConflicts(input, adjustment)).toBe(false);
    const plan = await buildPlan(input, taskChooser);
    const pin = plan.slots.find((slot) => slot.targetId === adjustment.targetId)!;
    expect(pin.chosen).toMatchObject({ taskId: "report", start: at("17:00"), end: at("17:50") });
    expect(taskMinutes(plan)).toBeLessThanOrEqual(200);
    expect(chosen(plan).filter((c) => c !== pin.chosen).every((c) => !overlaps(c.start, c.end, pin.start, pin.end))).toBe(true);
    expect(chosen(plan).some((c) => c.choice === "task" && c.start === adjustment.originalStart)).toBe(false);
    expect(input).toEqual(before);
    const whileWorking = await buildPlan({ ...input, now: at("17:05") });
    expect(whileWorking.now).toMatchObject({ kind: "task", start: at("17:00"), end: at("17:50") });
  });

  it("counts every pin and cancellation once and never allocates the withheld task minutes", async () => {
    const pin = move("task", "08:20", "17:00", "17:50", "09:10");
    const cancelled: PlanAdjustment = { ...pin, targetId: "second-block", originalStart: at("12:00"), originalEnd: at("12:50"), action: "cancel", start: undefined, end: undefined };
    const input = day({ tasks: [{ id: "report", title: "レポート", remainingMinutes: 120 }], adjustments: [pin, cancelled, pin] });
    for (let i = 0; i < 3; i++) {
      const plan = await buildPlan(input, taskChooser);
      expect(plan.slots.filter((slot) => slot.targetId === pin.targetId)).toHaveLength(1);
      expect(taskMinutes(plan)).toBeLessThanOrEqual(70); // 50 pinned + 20 automatic; cancelled 50 stays unallocated.
      expect(chosen(plan).filter((c) => c.choice === "task").every((c) => !overlaps(c.start, c.end, at("12:00"), at("12:50")))).toBe(true);
      expect(input.tasks[0]!.remainingMinutes).toBe(120);
    }
  });

  it("undo is removal of that constraint: it restores the automatic budget without changing task facts", async () => {
    const input = day();
    const cancel: PlanAdjustment = { targetId: "removed-block", kind: "task", taskId: "report", originalStart: at("08:20"), originalEnd: at("09:10"), action: "cancel" };
    const before = await buildPlan(input, taskChooser);
    const cancelled = await buildPlan({ ...input, adjustments: [cancel] }, taskChooser);
    const undone = await buildPlan({ ...input, adjustments: [] }, taskChooser);
    expect(taskMinutes(cancelled)).toBeLessThan(taskMinutes(before));
    expect(undone).toEqual(before);
    expect(input.tasks[0]!.remainingMinutes).toBe(200);
  });

  it("a deleted task cannot be reconstructed by an old pin", async () => {
    const pin = move("task", "08:20", "17:00", "17:50", "09:10");
    const input = day({ tasks: [], adjustments: [pin] });
    expect(planAdjustmentConflicts(input, pin)).toBe(true);
    expect((await buildPlan(input)).slots.some((slot) => slot.targetId === pin.targetId)).toBe(false);
  });

  it("a pinned nap is not replaced by AI and no second automatic nap is allocated", async () => {
    const pin = move("nap", "12:00", "13:00", "13:20", "12:20");
    const input = day({ sleep: [{ date: "2026-11-02", start: at("02:30"), end: at("07:30"), source: "call" }], adjustments: [pin] });
    const plan = await buildPlan(input, taskChooser);
    expect(chosen(plan).filter((c) => c.choice === "nap")).toHaveLength(1);
    expect(plan.slots.find((s) => s.targetId === pin.targetId)?.chosen?.start).toBe(at("13:00"));
  });

  it("cancels only the original walk/nap occurrence and permits different opportunities", async () => {
    const walks = day({ tasks: [] });
    const initial = await buildPlan(walks);
    const original = chosen(initial).find((c) => c.choice === "walk")!;
    const cancel: PlanAdjustment = { targetId: "walk-one", kind: "walk", originalStart: original.start, originalEnd: original.end, action: "cancel" };
    const result = await buildPlan({ ...walks, adjustments: [cancel] });
    const laterWalks = chosen(result).filter((c) => c.choice === "walk");
    expect(laterWalks.length).toBeGreaterThan(0);
    expect(laterWalks.every((c) => !overlaps(c.start, c.end, original.start, original.end))).toBe(true);
    const sleepy = day({ now: at("12:00"), tasks: [], sleep: [{ date: "2026-11-02", start: at("02:30"), end: at("07:30"), source: "call" }],
      events: [{ id: "short", title: "予定", start: at("12:30"), end: at("13:00"), category: "class", fixed: true }] });
    const nap = chosen(await buildPlan(sleepy)).find((c) => c.choice === "nap")!;
    const afterCancel = await buildPlan({ ...sleepy, adjustments: [{ targetId: "nap-one", kind: "nap", originalStart: nap.start, originalEnd: nap.end, action: "cancel" }] });
    expect(chosen(afterCancel).filter((c) => c.choice === "nap").map((c) => c.start)).toEqual([at("13:00")]);
  });
});

describe("resolved anchors, protection and current action", () => {
  it("置かない帯へのタスク移動は衝突として扱い、就寝との重なりは許す", async () => {
    const sleep = move("sleep", "23:45", "22:30");
    const input = day({ noTaskIntervals: [
      { start: at("17:00"), end: at("18:00") },
      { start: at("02:00", "2026-11-03"), end: at("03:00", "2026-11-03") },
    ] });
    expect(planAdjustmentConflicts(input, move("task", "08:20", "17:00", "17:50", "09:10"))).toBe(true);
    expect(planAdjustmentConflicts(input, sleep)).toBe(false);
    const plan = await buildPlan({ ...input, adjustments: [sleep] });
    expect(plan.sleepPlanning).toMatchObject({ conflictingEventIds: [], needsReplanning: false });
    expect(plan.questions?.some((q) => q.question.includes("睡眠と予定が重なっています"))).toBe(false);
  });

  it("moves dinner before allocation and presents the meal at its new time", async () => {
    const adjustment = move("dinner", "20:45", "19:30");
    const input = day({ mealClockMinutes: { dinner: 20 * 60 + 45 }, adjustments: [adjustment] });
    expect(planAdjustmentConflicts(input, adjustment)).toBe(false);
    const plan = await buildPlan({ ...input, now: at("19:35") }, taskChooser);
    expect(plan.anchors.find((a) => a.kind === "dinner")).toMatchObject({ at: at("19:30"), targetId: adjustment.targetId });
    expect(chosen(plan).every((c) => !overlaps(c.start, c.end, at("19:30"), at("20:15")))).toBe(true);
    expect(plan.now).toMatchObject({ kind: "dinner", start: at("19:30") });
    expect(input.meals).toEqual({});

    const actual = await buildPlan({ ...input, meals: { dinner: { eaten: true, at: at("16:30") } } });
    expect(actual.slots.some(s => overlaps(s.start, s.end, at("16:30"), at("17:15")))).toBe(false);
    expect(actual.slots.some(s => overlaps(s.start, s.end, at("19:30"), at("20:15")))).toBe(true);
  });

  it("moves tonight's bedtime and recomputes wind-down, dinner, bathing, caffeine and now", async () => {
    const adjustment = move("sleep", "23:45", "22:30");
    const input = day({ adjustments: [adjustment] });
    expect(planAdjustmentConflicts(input, adjustment)).toBe(false);
    const plan = await buildPlan({ ...input, now: at("22:35") });
    expect(plan.latestBedtime).toBe(at("22:30"));
    expect(plan.windDown).toBe(at("21:30"));
    expect(plan.caffeineCutoff).toBe(at("16:30"));
    expect(plan.anchors.find((a) => a.kind === "dinner")?.at).toBe(at("19:30"));
    expect(plan.anchors.find((a) => a.kind === "bath")?.at).toBe(at("20:30"));
    expect(plan.now?.kind).toBe("sleep");
    expect(input.profile.preferredBedtimeMinute).toBeUndefined();
    expect(plan.sleepPlanning?.baseline.observedNights).toBe(1);
  });

  it("preserves separate preparation pins and rejects a bedtime that would overlap them", async () => {
    const bath = move("bath", "21:45", "20:30");
    const charge = move("charge", "21:45", "20:20");
    const sleep = move("sleep", "23:45", "22:30");
    const input = day({ adjustments: [bath, charge] });
    expect(planAdjustmentConflicts(input, sleep)).toBe(false);
    const plan = await buildPlan({ ...input, adjustments: [bath, charge, sleep] });
    expect(plan.anchors.find((a) => a.kind === "bath")?.at).toBe(at("20:30"));
    expect(plan.anchors.find((a) => a.kind === "charge")?.at).toBe(at("20:20"));
    expect(planAdjustmentConflicts(input, move("sleep", "23:45", "20:45"))).toBe(true);
  });

  it("cancelling dinner hides its suggestion but keeps the meal window protected and asks about timing", async () => {
    const input = day({ now: at("20:50"), adjustments: [{ targetId: "dinner", kind: "dinner", action: "cancel", originalStart: at("20:45") }] });
    const plan = await buildPlan(input, taskChooser);
    expect(plan.anchors.some((a) => a.kind === "dinner")).toBe(false);
    expect(plan.now?.kind).not.toBe("dinner");
    expect(chosen(plan).every((c) => !overlaps(c.start, c.end, at("20:45"), at("21:30")))).toBe(true);
    expect(plan.questions?.some((q) => q.topic === "meals" && q.question.includes("取り消しました"))).toBe(true);
    expect(input.meals.dinner).toBeUndefined();
  });

  it("cancelling sleep does not release night hours for tasks or claim the user slept", async () => {
    const input = day({ now: at("23:50"), adjustments: [{ targetId: "sleep", kind: "sleep", action: "cancel", originalStart: at("23:45") }] });
    const plan = await buildPlan(input, taskChooser);
    expect(plan.latestBedtime).toBe(at("23:45"));
    expect(plan.anchors.some((a) => a.kind === "sleep")).toBe(false);
    expect(plan.now).toBeNull();
    expect(chosen(plan).every((c) => Date.parse(c.end) <= Date.parse(plan.windDown))).toBe(true);
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(input.sleep).toHaveLength(1);
  });

  it("supports after-midnight bedtime on the preceding planning day", async () => {
    const input = day({ events: [], profile: { ...DEFAULT_PROFILE, fixedWakeMinute: 9 * 60 }, now: at("22:00") });
    const adjustment = { ...move("sleep", "23:45", "00:30"), start: at("00:30", "2026-11-03") };
    expect(planAdjustmentConflicts(input, adjustment)).toBe(false);
    const plan = await buildPlan({ ...input, adjustments: [adjustment] });
    expect(plan.date).toBe("2026-11-02");
    expect(plan.latestBedtime).toBe(at("00:30", "2026-11-03"));
    expect(plan.windDown).toBe(at("23:30"));
  });

  it("uses an explicitly moved lunch while finding the automatic dinner window", async () => {
    const adjustment = move("lunch", "11:30", "20:30");
    expect(planAdjustmentConflicts(day(), adjustment)).toBe(false);
    const plan = await buildPlan(day({ adjustments: [adjustment] }));
    expect(plan.anchors.find((a) => a.kind === "lunch")?.at).toBe(at("20:30"));
    expect(plan.anchors.find((a) => a.kind === "dinner")?.at).toBe(at("21:00"));
  });

  it("keeps offsets and the planning day across a daylight-saving transition", async () => {
    const input = day({ date: "2026-11-01", timeZone: "America/New_York", events: [], sleep: [],
      now: "2026-11-01T18:00:00-05:00", profile: { ...DEFAULT_PROFILE, fixedWakeMinute: 9 * 60 } });
    const adjustment: PlanAdjustment = { targetId: "dst-sleep", kind: "sleep", action: "move",
      originalStart: "2026-11-02T01:15:00-05:00", start: "2026-11-02T00:30:00-05:00" };
    expect(planAdjustmentConflicts(input, adjustment)).toBe(false);
    const plan = await buildPlan({ ...input, adjustments: [adjustment] });
    expect(plan.date).toBe("2026-11-01");
    expect(plan.latestBedtime).toBe("2026-11-02T00:30:00-05:00");
    expect(plan.windDown).toBe("2026-11-01T23:30:00-05:00");
  });
});

describe("saved intent when later context changes", () => {
  it("retains a saved pin as intent but stops offering it after a Calendar collision", async () => {
    const pin = move("task", "08:20", "17:00", "17:50", "09:10");
    const input = day({ now: at("17:05"), adjustments: [pin] });
    input.events.push({ id: "new-meeting", title: "急な予定", start: at("17:00"), end: at("18:00"), category: "work", fixed: true });
    const plan = await buildPlan(input, taskChooser);
    expect(plan.slots.some((slot) => slot.targetId === pin.targetId)).toBe(false);
    expect(chosen(plan).every((c) => !overlaps(c.start, c.end, at("17:00"), at("18:00")))).toBe(true);
    expect(plan.now).toBeNull();
    expect(plan.questions?.some((q) => q.question.includes("両立しなくなっています"))).toBe(true);
    const question = plan.questions?.find((q) => q.question.includes("両立しなくなっています"))?.question;
    expect(question).toContain("17:00の「レポート」");
    expect(question).toContain("時刻を変えますか？ それとも今日は外しますか？");
    expect(question).not.toContain(pin.targetId);
    expect(input.adjustments).toEqual([pin]);
  });

  it("does not shorten or execute a pin that exceeds newly confirmed remaining work", async () => {
    const pin = move("task", "08:20", "17:00", "17:50", "09:10");
    const input = day({ now: at("17:05"), adjustments: [pin], tasks: [{ id: "report", title: "レポート", remainingMinutes: 20 }] });
    const plan = await buildPlan(input, taskChooser);
    expect(plan.slots.some((slot) => slot.targetId === pin.targetId)).toBe(false);
    expect(taskMinutes(plan)).toBe(0);
    expect(plan.now).toBeNull();
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(input.tasks[0]!.remainingMinutes).toBe(20);
    expect(input.adjustments?.[0]?.end).toBe(at("17:50"));
  });

  it("does not hide a valid pin merely because time elapsed or infer actual work", async () => {
    const pin = move("task", "08:20", "17:00", "17:50", "09:10");
    const input = day({ now: at("19:05"), adjustments: [pin] });
    const plan = await buildPlan(input, taskChooser);
    expect(plan.slots.find((slot) => slot.targetId === pin.targetId)?.chosen?.end).toBe(at("17:50"));
    expect(input.tasks[0]!.remainingMinutes).toBe(200);
    expect(plan.questions?.some((q) => q.question.includes("両立しなくなっています"))).toBe(false);
  });

  it("withholds an invalid sleep pin and keeps the newly required sleep window free of work", async () => {
    const pin = move("sleep", "23:45", "23:30");
    const input = day({ now: at("22:00"), adjustments: [pin],
      events: [{ id: "early", title: "翌朝早い予定", start: at("07:00", "2026-11-03"), end: at("08:00", "2026-11-03"), category: "class", fixed: true }] });
    const plan = await buildPlan(input, taskChooser);
    expect(plan.anchors.some((a) => a.kind === "sleep")).toBe(false);
    expect(chosen(plan).every((c) => Date.parse(c.end) <= Date.parse(at("21:15")))).toBe(true);
    expect(plan.sleepPlanning?.needsReplanning).toBe(true);
    expect(input.adjustments).toEqual([pin]);
  });
});

describe("move conflict validation", () => {
  it.each([
    ["fixed Calendar", "10:00", "10:50"],
    ["protected lunch", "11:40", "12:30"],
    ["protected sleep", "23:30", "00:20"],
    ["protected bath", "21:45", "22:35"],
    ["past time", "07:30", "08:20"],
    ["duration change", "17:00", "17:40"],
  ])("rejects %s without shifting the requested time", (_reason, start, end) => {
    const adjustment = move("task", "08:20", start, end, "09:10");
    const copy = structuredClone(adjustment);
    expect(planAdjustmentConflicts(day(), adjustment)).toBe(true);
    expect(adjustment).toEqual(copy);
  });

  it("rejects independent pins overlapping each other and task allocations beyond remaining work", () => {
    const first = move("task", "08:20", "17:00", "17:50", "09:10");
    const other = { ...move("walk", "12:00", "17:30", "17:50", "12:20"), targetId: "walk-two" };
    expect(planAdjustmentConflicts(day({ adjustments: [first] }), other)).toBe(true);
    const second = { ...move("task", "12:00", "15:30", "16:20", "12:50"), targetId: "task-two" };
    expect(planAdjustmentConflicts(day({ tasks: [{ id: "report", title: "レポート", remainingMinutes: 80 }], adjustments: [first] }), second)).toBe(true);
  });

  it("rejects sleeping too late, missing duration, malformed time and duration-bearing anchor payloads", () => {
    expect(planAdjustmentConflicts(day(), { ...move("sleep", "23:45", "00:30"), start: at("00:30", "2026-11-03") })).toBe(true);
    expect(planAdjustmentConflicts(day(), move("task", "08:20", "17:00"))).toBe(true);
    expect(planAdjustmentConflicts(day(), { ...move("dinner", "20:45", "19:30"), start: "not-a-time" })).toBe(true);
    expect(planAdjustmentConflicts(day(), move("dinner", "20:45", "19:30", "20:15", "21:30"))).toBe(true);
  });

  it("keeps exact boundary adjacency valid", () => {
    expect(planAdjustmentConflicts(day(), move("task", "08:20", "12:00", "12:50", "09:10"))).toBe(false);
    expect(planAdjustmentConflicts(day(), move("task", "08:20", "17:10", "18:00", "09:10"))).toBe(false);
  });
});
