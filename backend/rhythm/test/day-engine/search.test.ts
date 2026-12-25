import { afterEach, expect, it, vi } from "vitest";
import { compareAnswers, estimateCapacity, projectSchedule, tryChange, verifyDecision } from "../../src/index.js";
import * as choice from "../../src/day-engine/choice.js";
import * as plans from "../../src/day-engine/decide.js";
import * as milestones from "../../src/day-engine/milestones.js";
import * as placement from "../../src/day-engine/placement.js";
import * as verification from "../../src/day-engine/verify.js";
import { action, at, day, input, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
const days = [day(0, { capacity, free: [] })];
const linked = (id: string, deadline: number) => ({ ...task(id, deadline, action(id, 40)), teamLinked: true });

afterEach(() => vi.restoreAllMocks());

it("日上限65分を使い切ったら、先の65分を守ったまま20分を足す再配置を試さない", () => {
  const tasks = Array.from({ length: 12 }, (_, i) => {
    const id = String(i);
    return task(id, at(17), { ...action(id, 20), splittable: false });
  });
  const engine = input({
    days: [day(0, { capacity, free: [window(at(9), 100)] })],
    tasks: [task("first", at(16), action("first", 65)), ...tasks],
  });
  const attempts = vi.spyOn(choice, "selectBlock");
  const result = plans.projectWork(engine);
  expect(result.decision.usedMinutes).toBe(65);
  expect(result.decision.blocks.every(b => b.taskId === "first")).toBe(true);
  expect(verifyDecision(engine, result)).toEqual([]);
  const retries = attempts.mock.calls.filter(([, , , request]) => !request.firstFit && request.task.id !== "first");
  expect(retries).toHaveLength(0);
});

it("42日40工程でも中間期限の先送り試算を16回までに収める", () => {
  const steps = Array.from({ length: 40 }, (_, i) => ({ ...action("a", 15, 1, i), goalId: "g" + String(i) }));
  const engine = input({
    days: Array.from({ length: 42 }, (_, i) => day(i, { capacity })),
    tasks: [task("a", at(17, 0, 41), ...steps)],
  });
  const result = plans.projectWork(engine);
  expect(result.replans).toBe(16);
  expect(result.decision.milestones).toHaveLength(40);
  expect(verifyDecision(engine, result)).toEqual([]);
});

it("点数なしの42日で20件に8行動ずつあっても、全件の締切延長を上限内に見つける", () => {
  const tasks = Array.from({ length: 20 }, (_, i) => {
    const id = "t" + String(i).padStart(2, "0");
    const steps = Array.from({ length: 8 }, (_, j) => {
      const step = action(id, 20 + j % 3 * 10, ([1, 2, 3] as const)[(i + j) % 3], j);
      step.goalId = id + (j < 4 ? "g0" : "g1");
      step.skippable = j % 4 === 3;
      step.splittable = j % 5 !== 2;
      if (j % 6 === 1) {
        step.aiAssist = "prep";
        step.minutesSource = "table";
      }
      return step;
    });
    return { ...task(id, at(17, 0, i % 7), ...steps), teamLinked: i % 5 === 0 };
  });
  const engine = input({
    now: at(9), tasks, preparationAllowed: true,
    days: Array.from({ length: 42 }, (_, i) => day(i, {
      free: [window(at(9, 0, i), 180), window(at(14, 0, i), 180), window(at(19, 0, i), 120)],
    })),
  });
  const result = projectSchedule(engine);
  expect(result.decision.incompleteAlternativeTaskIds).toBeUndefined();
  const resolved = result.decision.alternatives.filter(a => a.kind === "deadline" && a.resolves);
  expect(resolved.map(a => a.taskId).sort()).toEqual(tasks.map(t => t.id));
  expect(verifyDecision(engine, result)).toEqual([]);
});

it("多数の不足を締切順・同点は入力順で試し、探索できなかったタスクを返す", () => {
  const tasks = Array.from({ length: 14 }, (_, i) => {
    const id = String(30 - i);
    return { ...linked(id, at(i % 2 ? 16 : 17)), actions: Array.from({ length: 39 }, (_, j) =>
      ({ ...action(id, 20, 1, j), splittable: false })) };
  });
  const engine = input({ days, tasks });
  const order = tasks.filter((_, i) => i % 2).concat(tasks.filter((_, i) => !(i % 2))).map(t => t.id);
  const base = vi.spyOn(plans, "projectWork");
  const revisions = vi.spyOn(plans, "forwardPlan");
  const { decision } = projectSchedule(engine);
  const count = base.mock.calls.length + revisions.mock.calls.length - 1;
  expect(count).toBe(448);
  expect(decision.alternatives.map(a => a.taskId)).toEqual(order.slice(0, 11));
  expect(decision.incompleteAlternativeTaskIds).toEqual(order.slice(11));
  expect(projectSchedule(engine).decision).toEqual(decision);
  expect(decision.alternatives[0]).toEqual({ taskId: order[0], kind: "team", resolves: true, shortageAfter: 0 });
});

it("一つの候補に多数の変更がある場合も、行動ごとの試算に同じ上限を掛ける", () => {
  const tasks = Array.from({ length: 13 }, (_, index) => {
    const id = "t" + String(index);
    return task(id, at(16), ...Array.from({ length: 40 }, (_, i) => ({ ...action(id, 20, 1, i), splittable: false })));
  });
  const engine = input({ days, tasks });
  const base = vi.spyOn(plans, "projectWork");
  const revisions = vi.spyOn(plans, "forwardPlan");
  const { decision } = projectSchedule(engine);
  expect(base.mock.calls.length + revisions.mock.calls.length - 1).toBe(448);
  expect(decision.incompleteAlternativeTaskIds).toEqual(["t11", "t12"]);
  expect(decision.alternatives).toEqual([]);
});

it("回答比較は質問の途中で選択肢を落とさず、締切が近い質問から上限まで試す", () => {
  const engine = input({ days, tasks: [linked("a", at(12))] });
  const questions = Array.from({ length: 70 }, (_, i) => ({
    id: "q" + String(i), dueAt: at(12) - i * 60_000,
    answers: [{ id: "yes", input: { ...engine, tasks: [] } }, { id: "no", input: { ...engine } }],
  }));
  const plansBuilt = vi.spyOn(plans, "projectWork");
  const result = compareAnswers(engine, questions);
  expect(plansBuilt.mock.calls.length - 1).toBe(128);
  expect(result.ranked.map(q => q.id)).toEqual(questions.slice(6).reverse().map(q => q.id));
  expect(result.ranked.every(q => q.answers.length === 2)).toBe(true);
});

it("不成立の延長案のために中間期限と検査を繰り返さず、返す案は実際に検査する", () => {
  const engine = input({
    days: Array.from({ length: 8 }, (_, i) => day(i, { capacity, free: [] })),
    tasks: [{ ...linked("a", at(15)), actions: [{ ...action("a", 40), goalId: "g" }] }],
  });
  const deadlines = vi.spyOn(milestones, "milestonesFor");
  const checks = vi.spyOn(verification, "verifyDecision");
  const placements = vi.spyOn(placement, "placeDay");
  const { decision } = projectSchedule(engine);
  expect(decision.incompleteAlternativeTaskIds).toBeUndefined();
  expect(decision.alternatives.map(a => a.kind)).toEqual(["team"]);
  expect(checks).toHaveBeenCalledTimes(1);
  expect(deadlines.mock.calls.length).toBeLessThanOrEqual(2);
  const impossible = placements.mock.calls.filter(([day]) =>
    day.date !== engine.date && day.tasks.some(t => t.dueAt && t.dueAt > at(15)));
  expect(impossible).toHaveLength(0);
  for (const option of decision.alternatives) {
    const trial = tryChange(engine, option);
    expect(trial.violations).toEqual([]);
    expect(verifyDecision(trial.input, trial)).toEqual([]);
  }
});
