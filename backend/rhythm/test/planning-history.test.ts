import { describe, expect, it } from "vitest";
import { buildPlan } from "../src/plan.js";
import { delayedTaskProposals, estimateThroughput } from "../src/planning-history.js";
import { student } from "./fixtures.js";

const today = "2026-12-05";
const now = "2026-12-05T09:00:00+09:00";
const log = (workDate: string, minutes: number) => ({ workDate, minutes });

describe("historical throughput", () => {
  it("takes the median of dated daily totals over six complete local dates, including reported zero", () => {
    const logs = [log("2026-11-29", 10), log("2026-11-29", 20), log("2026-11-30", 0),
      log("2026-12-01", 100), log("2026-12-04", 40), log(today, 500), log("2026-11-28", 300)];
    expect(estimateThroughput(today, logs)).toEqual({
      fromDate: "2026-11-29", throughDate: "2026-12-04", observedDays: 4, minutesPerObservedDay: 35,
    });
    expect(estimateThroughput(today, [...logs].reverse())).toEqual(estimateThroughput(today, logs));
  });

  it("requires three distinct observed dates and ignores unreported days and invalid records", () => {
    const logs = [log("2026-11-29", 20), log("2026-11-29", 30), log("2026-11-30", 10),
      log("2026-11-31", 60), log("2026-12-01", -1), log("2026-12-02", NaN),
      log("2026-12-03", 1000), log("2026-12-03", 1000)];
    expect(estimateThroughput(today, logs)).toBeUndefined();
    expect(estimateThroughput(today, [])).toBeUndefined();
  });
});

describe("delayed task proposals", () => {
  const task = Object.freeze({ id: "report", title: "報告書", dueAt: "2026-12-04T16:00:00+09:00",
    remainingActions: 2, actualMinutes: 70, firstStep: "表の件数を確認する" });

  it("残りを時間で切らず、木の先頭の行動だけを次に回す", () => {
    const [proposal] = delayedTaskProposals([task], now);
    expect(proposal).toEqual({ taskId: task.id, dueAt: task.dueAt, nextAction: task.firstStep,
      remainingActions: 2, suggestBreakdown: true });
    expect(task.actualMinutes).toBe(70);
    expect(task.remainingActions).toBe(2);
  });

  it("残り1個でも提案し、実働時間を変えても提案は変わらない", () => {
    const single = { ...task, remainingActions: 1 };
    const [proposal] = delayedTaskProposals([single], now);
    expect(proposal).toMatchObject({ remainingActions: 1, nextAction: task.firstStep });
    const different = { ...single, actualMinutes: 900 };
    expect(delayedTaskProposals([different], now)).toEqual([proposal]);
    expect(delayedTaskProposals([{ ...task, splittable: false }], now)[0]?.suggestBreakdown).toBe(false);
  });

  it("完了済み・仮の行動・期限前には遅れを推測しない", () => {
    const tasks = [{ ...task, provisional: true }, { ...task, remainingActions: 0 }, { ...task, dueAt: undefined },
      { ...task, dueAt: now }, { ...task, dueAt: "2026-12-05T10:00:00+09:00" }];
    expect(delayedTaskProposals(tasks, now)).toEqual([]);
  });

  it("puts earlier deadlines first and breaks ties by task id", () => {
    const tasks = [{ ...task, id: "z" }, { ...task, id: "a" }, { ...task, id: "first", dueAt: "2026-12-01T09:00:00+09:00" }];
    expect(delayedTaskProposals(tasks, now).map(p => p.taskId)).toEqual(["first", "a", "z"]);
  });

  it("uses the ten-minute grace for a recorded unstarted task, retaining an absent or future deadline", () => {
    const slot = { taskId: task.id, start: "2026-12-05T08:50:00+09:00", end: "2026-12-05T09:15:00+09:00" };
    const undated = { ...task, dueAt: undefined, status: "planned" as const };
    expect(delayedTaskProposals([undated], "2026-12-05T08:59:59+09:00", [slot])).toEqual([]);
    const [proposal] = delayedTaskProposals([undated], now, [slot]);
    expect(proposal?.missedStart).toBe(slot.start);
    expect(proposal).not.toHaveProperty("dueAt");
    const dueAt = "2026-12-06T12:00:00+09:00";
    expect(delayedTaskProposals([{ ...task, dueAt, status: "open" }], now, [slot])[0]).toMatchObject({ missedStart: slot.start, dueAt });
  });

  it("requires a published slot for the same task and a confirmed unstarted status", () => {
    const open = { ...task, dueAt: undefined, status: "open" as const };
    const slot = { taskId: open.id, start: "2026-12-05T08:00:00+09:00", end: "2026-12-05T08:25:00+09:00" };
    expect(delayedTaskProposals([open], now, [{ ...slot, taskId: "other" }])).toEqual([]);
    expect(delayedTaskProposals([{ ...open, status: "active" }, { ...open, status: undefined }], now, [slot])).toEqual([]);
  });

  it("does not call an unstarted task delayed from yesterday's slot or from a newly generated slot", async () => {
    const previousWork = [{ taskId: task.id, start: "2026-11-01T12:00:00+09:00", end: "2026-11-01T12:25:00+09:00" }];
    const plan = await buildPlan(student({ tasks: [{ ...task, status: "planned", dueAt: undefined }], previousWork }));
    expect(plan.delayedTaskProposals).toBeUndefined();
  });
});
