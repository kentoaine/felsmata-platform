import { expect, it } from "vitest";
import { estimateCapacity, projectSchedule, verifyDecision } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
function plan(minutes: number, free: number[]) {
  const step = action("a", minutes, 1);
  step.demand.emotional = 3;
  const engine = input({
    now: at(9), tasks: [task("a", at(17, 0, free.length - 1), step)],
    days: free.map((room, i) => day(i, { capacity, free: [window(at(9, 0, i), room)] })),
  });
  const result = projectSchedule(engine);
  const pieces = [result.decision, ...result.futureDecisions].map(d => d.blocks.map(b => (b.end - b.start) / minute));
  return { engine, result, pieces };
}

it.each([16, 17, 18, 19])("気の重い%d分は10分ずつに分けられないので一度で終える", minutes => {
  const { engine, result, pieces } = plan(minutes, [300]);
  expect(pieces).toEqual([[minutes]]);
  expect(result.decision.outlooks[0]?.shortageMinutes).toBe(0);
  expect(verifyDecision(engine, result)).toEqual([]);
});

it("気の重い行動が翌日に18分残っても完了する", () => {
  const { engine, result, pieces } = plan(50, [90, 90]);
  expect(pieces).toEqual([[15, 17], [18]]);
  expect(result.decision.outlooks[0]?.shortageMinutes).toBe(0);
  expect(verifyDecision(engine, result)).toEqual([]);
});

it("空きのない日を挟んだ続きには初回の15分上限を掛けない", () => {
  const { engine, result, pieces } = plan(60, [24, 0, 120]);
  expect(pieces).toEqual([[15], [], [45]]);
  expect(verifyDecision(engine, result)).toEqual([]);
});

it("検査器は気の重い行動の初回を全日程の進捗から数える", () => {
  const { engine, result } = plan(40, [300]);
  const [first, second] = result.decision.blocks;
  if (!first || !second) throw new Error("分割されていません");
  first.end = second.start = first.start + 25 * minute;
  expect(verifyDecision(engine, result)).toContainEqual({ date: engine.date, kind: "invalid_block", actionId: "a0" });
});

it("旧入力の1分短縮で分割条件が変わっても、従来の対処と新しい準備案の両方を返す", () => {
  const step = action("a", 20, 1);
  step.demand.emotional = 3;
  step.goalId = "g";
  step.aiAssist = "prep";
  step.minutesSource = "table";
  const engine = input({
    now: at(9), preparationAllowed: true, days: [day(0, { free: [window(at(9), 20)] })],
    tasks: [task("a", at(12), step)],
  });
  const { decision } = projectSchedule(engine);
  expect(decision.outlooks[0]).toMatchObject({ todayMinutes: 20, shortageMinutes: 12, remedies: ["ask"] });
  expect(decision.alternatives).toContainEqual({ taskId: "a", kind: "prep", resolves: true, shortageAfter: 0 });
  expect(decision.milestones).toEqual([
    { taskId: "a", goalId: "g", plannedDay: engine.date, latestDay: engine.date, slackDays: 0 },
  ]);

  const later = { ...step, id: "a1", order: 1 };
  const followUp = projectSchedule({
    ...engine, days: [day(0, { free: [window(at(9), 35)] })],
    tasks: [task("a", at(12), action("a", 65, 1), later)],
  });
  expect(followUp.decision.outlooks[0]?.remedies).toEqual(["prep", "ask"]);
});
