import { deepStrictEqual, ok } from "node:assert/strict";
import { expect, it } from "vitest";
import { estimateCapacity, planDateFor, planDayStart, projectWork, verifyDecision, type EngineInput } from "../../src/index.js";
import { morning, scenarios } from "../scenarios/friday.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";
import { branchedCase, milestoneCase } from "./milestone-cases.js";

const capacity = estimateCapacity({ version: 1 });
const good = task("a", at(17, 0, 1), { ...action("a", 30, 1), goalId: "good", splittable: false });
const blocked = { ...action("z", 45, 1), goalId: "blocked", splittable: false };
const days = [day(0, { capacity, free: [window(at(9), 120)] }), day(1, { capacity, free: [window(at(9, 0, 1), 80)] })];

it("記録なしの先の日に85分すべてを置ける旧入力の工程に1日の余裕を付ける", () => {
  const step = { ...action("a", 30, 2), goalId: "draft" };
  const engine = input({
    days: [day(), day(1, { free: [window(at(15, 0, 1), 130)] }), day(2, { free: [window(at(9, 0, 2), 55)] })],
    tasks: [task("a", at(17, 0, 2), step, action("a", 55, 3, 1))],
  });
  const trial = projectWork({ ...engine, declined: [{ actionId: step.id, until: at(4, 0, 1) }] });
  expect(trial.decision.outlooks[0]?.shortageMinutes).toBe(0);
  const worked = trial.futureDecisions.flatMap(d => d.blocks).reduce((n, b) => n + (b.end - b.start) / minute, 0);
  expect(worked).toBe(85);
  expect(projectWork(engine).decision.milestones[0]?.slackDays).toBe(1);
});

it.each([
  { name: "依存先がない", other: task("z", good.dueAt, { ...blocked, after: ["missing"] }) },
  { name: "依存先がなく2日分の余力より長い", other: task("z", good.dueAt, { ...blocked, minutes: 200, after: ["missing"] }) },
  { name: "循環", other: task("z", good.dueAt, { ...blocked, after: ["z1"] }, { ...action("z", 45, 1, 1), after: ["z0"] }) },
  { name: "期間外", other: { ...task("z", at(17, 0, 5), blocked), horizonComplete: false, notBefore: at(9, 0, 1) } },
])("$name の行動は別の工程の余裕を奪わない", ({ other }) => {
  for (const tasks of [[good, other], [other, good]]) {
    const engine = input({ days, tasks });
    const plan = projectWork(engine);
    expect(plan.decision.milestones.find(m => m.taskId === "a")).toEqual({
      taskId: "a", goalId: "good", plannedDay: days[0]?.date, latestDay: days[1]?.date, slackDays: 1,
    });
    expect(verifyDecision(engine, plan)).toEqual([]);
  }
});

it("後続が未完なら全工程の余裕は0日。完了できる工程は予定日、未完の工程は作業期限を返す", () => {
  const steps = [60, 100, 60].map((minutes, i) => ({
    ...action("b", minutes, i === 1 ? 3 : 1, i), goalId: "g" + String(i), splittable: i !== 1,
  }));
  const plan = input({
    days: [0, 1, 2].map(i => day(i, {
      capacity: { ...capacity, cognitive: i === 1 ? 0.45 : 1 }, free: [window(at(9, 0, i), 200)],
    })),
    tasks: [task("b", at(17, 0, 2), ...steps)],
  });
  const result = projectWork(plan);
  expect(result.decision.outlooks[0]?.shortageMinutes).toBeGreaterThan(0);
  const goals = result.decision.milestones;
  expect(goals.map(m => m.plannedDay)).toEqual([plan.date, day(2).date, null]);
  expect(goals.map(m => [m.latestDay, m.slackDays])).toEqual([[plan.date, 0], [day(2).date, 0], [day(2).date, 0]]);
  expect(verifyDecision(plan, result)).toEqual([]);
  const last = goals.at(-1);
  if (!last) throw new Error("未完の工程がありません");
  last.latestDay = plan.date;
  expect(verifyDecision(plan, result)).toContainEqual({ date: plan.date, kind: "milestone", taskId: "b", goalId: "g2" });
});

it("同締切の報告書と資料はIDを変えても工程の余裕が変わらない", () => {
  const week = scenarios[1];
  if (!week) throw new Error("競合する週がありません");
  const reference = morning(0, week.tasks, week).engine;
  const renamed = week.tasks.map(t => t.id !== "report" ? t : {
    ...t, id: "zreport", actions: t.actions.map(a => ({ ...a, taskId: "zreport" })),
  });
  const dates = (engine: EngineInput) => projectWork(engine).decision.milestones
    .map(({ goalId, latestDay, plannedDay, slackDays }) => [goalId, latestDay, plannedDay, slackDays]);
  expect(dates({ ...reference, tasks: renamed })).toEqual(dates(reference));
});

function unchanged(engine: EngineInput, change: EngineInput, seed: number) {
  const before = projectWork(engine);
  const after = projectWork(change);
  deepStrictEqual(verifyDecision(change, after), [], "seed=" + String(seed));
  for (const goal of before.decision.milestones) {
    const next = after.decision.milestones.find(m => m.goalId === goal.goalId);
    const example = JSON.stringify({ seed, goal, next });
    ok(next && next.slackDays <= goal.slackDays, example);
    if (next.latestDay <= goal.latestDay) continue;
    const work = change.tasks.find(t => t.id === next.taskId);
    ok(work?.dueAt && work.dueAt === engine.tasks.find(t => t.id === next.taskId)?.dueAt, example);
    ok(after.decision.outlooks.some(o => o.taskId === next.taskId && o.outlook === "short"), example);
    const cutoff = Math.min(work.dueAt, work.workUntil ?? Infinity);
    const last = planDateFor(new Date(cutoff - 1).toISOString(), change.timeZone);
    deepStrictEqual([next.latestDay, next.slackDays], [next.plannedDay ?? last, 0], example);
  }
}

it("単一タスク400件で締切を1日早めても余裕が増えず中間期限が遅くならない", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const { original, earlier } = milestoneCase(seed, true);
    unchanged(original, earlier, seed);
  }
});

it("単一タスク400件で翌日の余力を0.25下げても余裕は増えず、不足時だけ予定日か作業期限まで後ろに動く", () => {
  for (let seed = 1; seed <= 400; seed++) {
    const { original, reduced } = milestoneCase(seed, true);
    unchanged(original, reduced, seed);
  }
});

it.each([{ seed: 2, change: "earlier" }, { seed: 5, change: "reduced" }] as const)(
  "複数タスクでも、前倒しで予定日が動くだけでは別の工程の余裕を増やさない（$change）",
  ({ seed, change }) => {
    const sample = milestoneCase(seed, false);
    const before = projectWork(sample.original).decision.milestones;
    const after = projectWork(sample[change]).decision.milestones;
    for (const row of after) {
      const prior = before.find(m => m.goalId === row.goalId);
      ok(prior && row.slackDays <= prior.slackDays);
    }
  },
);

function checkDelays(from: number, count: number, sample: (seed: number) => EngineInput) {
  let deferred = 0, split = 0;
  for (let seed = from; seed < from + count; seed++) {
    const original = sample(seed);
    const { decision: before, futureDecisions, reservations } = projectWork(original);
    const milestones = before.milestones.map(row => row.slackDays ? { ...row, plannedDay: row.latestDay, slackDays: 0 } : row);
    const delayed = {
      decision: { ...before, milestones, blocks: reservations[0] ?? [] },
      futureDecisions: reservations.slice(1).map((blocks, i) => ({ ...futureDecisions[i] ?? before, blocks })),
    };
    deepStrictEqual(verifyDecision(original, delayed), [], "seed=" + String(seed));
    for (const goal of before.milestones) {
      if (!goal.slackDays) continue;
      const steps = original.tasks.flatMap(t => t.actions.filter(a => a.goalId === goal.goalId));
      const until = planDayStart(goal.latestDay, original.timeZone);
      const work = reservations.flat().filter(b => steps.some(a => a.id === b.actionId));
      ok(work.some(b => b.start >= until));
      if (work.some(b => b.start < until)) {
        split++;
        continue;
      }
      const declined = steps.map(a => ({ actionId: a.id, until }));
      const after = projectWork({ ...original, declined }).decision;
      for (const row of after.outlooks) {
        const prior = before.outlooks.find(o => o.taskId === row.taskId);
        ok(prior && row.shortageMinutes <= prior.shortageMinutes, JSON.stringify({ seed, goal, prior, row }));
      }
      deferred++;
    }
  }
  ok(deferred > 0 && split > 0);
}

it("400件で全工程を中間期限まで遅らせても不足せず、1日で済む工程は開始を待っても不足が増えない", () => {
  checkDelays(1, 400, seed => milestoneCase(seed, seed % 2 === 0).original);
});

it.each([1, 201, 401, 601, 801])("気の重い行動・分岐・複数行動の工程も中間期限を守れる（%iから200件）", from => {
  checkDelays(from, 200, branchedCase);
});

it("準備と分割できない提出を一緒に先送りして不足する日は、工程全体の開始を遅らせない", () => {
  const engine = branchedCase(110);
  const result = projectWork(engine);
  const steps = engine.tasks[0]?.actions.slice(2) ?? [];
  const latest = result.decision.milestones.find(m => m.goalId === "t0g1");
  ok(latest && steps.length === 2);
  const until = planDayStart(latest.latestDay, engine.timeZone);
  const declined = steps.map(a => ({ actionId: a.id, until }));
  const after = projectWork({ ...engine, declined });
  expect(after.decision.outlooks[0]?.shortageMinutes).toBe(97);
  const placed = result.reservations.flat().filter(b => steps.some(a => a.id === b.actionId));
  expect(placed.some(b => b.actionId === "t02" && b.start < until)).toBe(true);
  expect(placed.some(b => b.actionId === "t03" && b.start >= until)).toBe(true);
});
