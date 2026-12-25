import { expect, it } from "vitest";
import { decideDay, estimateCapacity, projectCapacity, projectSchedule, verifyDecision, type EngineInput } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
const days = [0, 1, 2].map(i => day(i, { capacity, free: [window(at(9, 0, i), 80)] }));
const step = (id: string, order: number, goalId: string, minutes = 45) =>
  ({ ...action(id, minutes, 1, order), goalId, splittable: false });
const date = (i: number) => day(i).date;
const due = at(17, 0, 2);
const chain = task("a", due, step("a", 0, "draft"), step("a", 1, "review"));

function project(engine: EngineInput) {
  const result = projectSchedule(engine);
  expect(verifyDecision(engine, result)).toEqual([]);
  expect(decideDay(engine).milestones).toEqual(result.decision.milestones);
  return result.decision.milestones;
}

it("余裕込みで35分不足しても、60分ずつの3工程はそれぞれの予定日を期限にする", () => {
  const goals = ["調べる", "書く", "直す"];
  const steps = goals.map((goalId, i) => ({ ...action("a", 60, 2, i), goalId }));
  const engine = input({
    now: at(9), tasks: [task("a", due, ...steps)],
    days: [0, 1, 2].map(i => day(i, { capacity: projectCapacity(capacity, i), free: [window(at(9, 0, i), 100)] })),
  });
  const result = projectSchedule(engine);
  expect(result.decision.outlooks).toMatchObject([{ outlook: "short", shortageMinutes: 35 }]);
  expect(result.decision.milestones).toEqual(goals.map((goalId, i) => ({
    taskId: "a", goalId, plannedDay: date(i), latestDay: date(i), slackDays: 0,
  })));
  expect(verifyDecision(engine, result)).toEqual([]);
  for (const goal of result.decision.milestones) goal.latestDay = engine.date;
  expect(verifyDecision(engine, result)).toEqual(goals.slice(1).map(goalId => ({
    date: engine.date, kind: "milestone", taskId: "a", goalId,
  })));
});

it("不足して未配置の工程は締切より早い作業期限を使い、朝4時の区切りは前日までとする", () => {
  const engine = input({
    days: days.map(d => ({ ...d, free: [], freeMinutes: 0 })),
    tasks: [{ ...chain, workUntil: at(4, 0, 2) }],
  });
  expect(project(engine)).toEqual(["draft", "review"].map(goalId => ({
    taskId: "a", goalId, plannedDay: null, latestDay: date(1), slackDays: 0,
  })));
});

it("後続の見積もりが最終日を使うので、先行工程の中間期限は前日", () => {
  const engine = input({ days, tasks: [chain] });
  expect(project(engine)).toEqual([
    { taskId: "a", goalId: "draft", plannedDay: date(0), latestDay: date(1), slackDays: 1 },
    { taskId: "a", goalId: "review", plannedDay: date(1), latestDay: date(2), slackDays: 1 },
  ]);
});

it("別タスクが最後の日を使えば、中間期限も一緒に繰り上がる。工程がないタスクも余力を使う", () => {
  const other = { ...task("b", due, { ...step("b", 0, "other"), goalId: null }), notBefore: at(9, 0, 2) };
  const engine = input({ days, tasks: [chain, other] });
  expect(project(engine)).toEqual([
    { taskId: "a", goalId: "draft", plannedDay: date(0), latestDay: date(0), slackDays: 0 },
    { taskId: "a", goalId: "review", plannedDay: date(1), latestDay: date(1), slackDays: 0 },
  ]);
  const reversed = { ...engine, tasks: [other, chain] };
  expect(decideDay(reversed).outlooks.find(o => o.taskId === "a")?.shortageMinutes).toBeGreaterThan(0);
  expect(project(reversed)).toEqual([
    { taskId: "a", goalId: "draft", plannedDay: date(0), latestDay: date(0), slackDays: 0 },
    { taskId: "a", goalId: "review", plannedDay: date(1), latestDay: date(1), slackDays: 0 },
  ]);
});

it("同じ日を取り合う2件に最終日の余力を二重に配らない", () => {
  const tasks = [task("a", due, step("a", 0, "one")), task("b", due, step("b", 0, "two"))];
  const engine = input({ days, tasks });
  expect(project(engine).map(row => row.latestDay).sort()).toEqual([date(1), date(2)]);
});

it("同じ工程の行動が別の日に分かれたら、すべてを完了した日を使う。未完なら予定日と正の余裕は返さない", () => {
  const together = task("a", due, step("a", 0, "write"), step("a", 1, "write"));
  const engine = input({ days, tasks: [together] });
  expect(project(engine)).toEqual([{ taskId: "a", goalId: "write", plannedDay: date(1), latestDay: date(2), slackDays: 1 }]);
  const stopped = { ...engine, declined: [{ actionId: "a1", until: at(8, 0, 3) }] };
  expect(project(stopped)).toMatchObject([{ taskId: "a", goalId: "write", plannedDay: null, slackDays: 0 }]);
});

it("合流する2枝と作業期限を逆算に含め、翌日の合意枠と就寝前を空ける", () => {
  const branch = task("a", due, { ...step("a", 0, "read", 20), after: [] },
    { ...step("a", 1, "notes", 20), after: [] }, { ...step("a", 2, "send", 30), after: ["a0", "a1"] });
  const hold = task("b", null, step("b", 0, "fixed", 20));
  const engine = input({ days: [day(0, { capacity }), day(1, {
    capacity, free: [window(at(9, 0, 1), 80)], agreed: [{ actionId: "b0", start: at(9, 0, 1), minutes: 20 }],
  }), day(2, { capacity, free: [window(at(9, 0, 2), 80)], windDown: at(9, 45, 2) })],
    tasks: [{ ...branch, workUntil: at(10, 0, 2) }, { ...hold, notBefore: at(9, 0, 1) }] });
  expect(project(engine).map(m => [m.goalId, m.latestDay])).toEqual([
    ["read", date(0)], ["notes", date(0)], ["send", date(1)],
  ]);
});

it("最終日の頭の余力が足りない工程だけを繰り上げ、未確認の範囲の締切は逆算しない", () => {
  const heavy = task("a", due, { ...step("a", 0, "think", 120), demand: { cognitive: 3, physical: 1, emotional: 1 } });
  const engine = input({ days: [day(0, { capacity }), day(1, { capacity }), day(2, { capacity: { ...capacity, cognitive: 0.5 } })],
    tasks: [heavy, { ...chain, id: "unknown", horizonComplete: false, actions: [step("unknown", 0, "later")] }] });
  expect(project(engine)).toMatchObject([{ taskId: "a", goalId: "think", latestDay: date(1) }]);
});

it("別の工程の期限、遅すぎる予定日、余裕の水増し、抜けた工程を検出する", () => {
  const engine = input({ days, tasks: [chain] });
  const result = projectSchedule(engine);
  const { decision } = result;
  const [first, ...rest] = decision.milestones;
  if (!first) throw new Error("先行工程がありません");
  for (const milestones of [
    rest, [{ ...first, latestDay: date(2), slackDays: 2 }, ...rest],
    [{ ...first, plannedDay: date(2), slackDays: -1 }, ...rest], [{ ...first, slackDays: 9 }, ...rest],
  ]) {
    const violations = verifyDecision(engine, { ...result, decision: { ...decision, milestones } });
    expect(violations).toContainEqual({ date: date(0), kind: "milestone", taskId: "a", goalId: "draft" });
  }
});
