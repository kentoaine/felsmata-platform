import { expect, it } from "vitest";
import { estimateCapacity, projectSchedule, verifyDecision, type EngineInput, type Placed } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
const simple = (values: Partial<EngineInput> = {}) => input({
  now: at(9), days: [day(0, { capacity })], tasks: [task("b", at(21), action("b", 40, 1))], ...values,
});

function tamper(plan: EngineInput, blocks: (original: Placed) => Placed[]) {
  const result = projectSchedule(plan);
  expect(verifyDecision(plan, result)).toEqual([]);
  const [first] = result.decision.blocks;
  if (!first) throw new Error("置き換える行動がありません");
  result.decision.blocks = blocks(first);
  return verifyDecision(plan, result).map(v => v.kind);
}

it("合意枠を消しても、合意を外して5分ずらしても検出する", () => {
  const plan = simple({ agreed: [{ actionId: "b0", start: at(9), minutes: 40 }] });
  expect(tamper(plan, () => [])).toContain("invalid_block");
  expect(tamper(plan, b => [{ ...b, ...window(at(9, 5), 40), agreed: false }])).toContain("invalid_block");
});

it("翌日の開始合意も照合し、実際の衝突と消えた合意を区別する", () => {
  const agreed = [{ actionId: "b0", start: at(9, 0, 1), minutes: 40, startOnly: true }];
  const plan = simple({
    days: [day(0, { capacity }), day(1, { capacity, agreed })],
    tasks: [{ ...task("b", at(21, 0, 1), action("b", 40, 1)), notBefore: at(9, 0, 1) }],
  });
  const schedule = projectSchedule(plan);
  expect(verifyDecision(plan, schedule)).toEqual([]);
  expect(verifyDecision(plan, { decision: schedule.decision, futureDecisions: [] })).toContainEqual({
    date: day(1).date, kind: "invalid_block", actionId: "b0",
  });
  plan.days = [day(0, { capacity }), day(1, { capacity, agreed, free: [] })];
  const blocked = projectSchedule(plan);
  expect(blocked.futureDecisions[0]?.conflicts).toHaveLength(1);
  expect(verifyDecision(plan, blocked)).toEqual([]);
});

it("前もって作業を終えた場合も翌々日の合意を無言で落とさない", () => {
  const agreed = [{ actionId: "b0", start: at(9, 0, 2), minutes: 40 }];
  const plan = simple({ days: [day(0, { capacity }), day(1, { capacity }), day(2, { capacity, agreed })] });
  const result = projectSchedule(plan);
  expect(result.futureDecisions[1]?.conflicts).toEqual([{ actionId: "b0", start: at(9, 0, 2) }]);
  expect(verifyDecision(plan, result)).toEqual([]);
});

it("疲れの申告から15分以内に新しい作業を始められない", () => {
  const plan = simple({ ease: { tiredAt: at(8, 50) }, tasks: [task("b", at(21), action("b", 20, 1))] });
  expect(tamper(plan, b => [{ ...b, ...window(at(9), 20) }])).toContain("break");
  expect(tamper(plan, b => [{ ...b, ...window(at(9, 5), 20) }])).toEqual([]);
});

it.each([
  { band: 0, time: 0.45, hour: 8, length: 10 },
  { band: 1, time: 0.5, hour: 9, length: 50 },
  { band: 2, time: 1, hour: 13, length: 40 },
])("帯$bandの上限は表示上の負荷によらず再計算する", ({ time, hour, length }) => {
  const plan = simple({
    now: at(8), days: [day(0, { capacity: { ...capacity, time } })],
    tasks: [task("b", at(21), action("b", 50, 3))],
  });
  expect(tamper(plan, b => [{ ...b, ...window(at(hour), length), need: 1, starter: true }])).toContain("invalid_block");
});

it("帯を2段超える10分の着手は1日に1度だけ", () => {
  const plan = simple({
    days: [day(0, { capacity: { ...capacity, time: 0.5 } })],
    tasks: [task("b", at(21), action("b", 20, 3))],
  });
  expect(tamper(plan, b => [9, 11].map(h => ({ ...b, ...window(at(h), 10), starter: true })))).toContain("invalid_block");
});

it("2分と28分の分割も、最後に2分だけ残す分割も検出する", () => {
  const plan = simple({ tasks: [task("b", at(21), action("b", 30, 1))] });
  for (const length of [2, 28]) {
    expect(tamper(plan, b => [{ ...b, ...window(at(9), length) },
      { ...b, ...window(at(10), 30 - length) }])).toContain("invalid_block");
  }
});

it("軽いものだけにする時刻より前の重作業を検出する", () => {
  const plan = simple({ ease: { lighterUntil: at(10) }, tasks: [task("b", at(21), action("b", 40, 3))] });
  expect(tamper(plan, b => [{ ...b, ...window(at(9), 40) }])).toContain("invalid_block");
});

it.each([40, 150])("空き%d分に90分の行動があるとき、未配置や余白の不足を0にできない", room => {
  const plan = simple({ days: [day(0, { capacity, free: [window(at(9), room)] })],
    tasks: [task("b", at(21), action("b", 90, 1))] });
  const result = projectSchedule(plan);
  expect(verifyDecision(plan, result)).toEqual([]);
  expect(result.decision.outlooks[0]?.shortageMinutes).toBeGreaterThan(0);
  for (const row of result.decision.outlooks) {
    row.shortageMinutes = 0;
    row.outlook = "ok";
  }
  expect(verifyDecision(plan, result)).toContainEqual({ date: plan.date, kind: "outlook", taskId: "b" });
});

it("作業時間が足りても、重作業だけで余白を使い切る場合の不足を検出する", () => {
  const plan = simple({ tasks: [task("b", at(21), action("b", 150, 3))] });
  const result = projectSchedule(plan);
  expect(result.decision.usedMinutes).toBe(150);
  expect(result.decision.outlooks[0]?.shortageMinutes).toBe(8);
  for (const row of result.decision.outlooks) {
    row.shortageMinutes = 0;
    row.outlook = "ok";
  }
  expect(verifyDecision(plan, result)).toContainEqual({ date: plan.date, kind: "outlook", taskId: "b" });
});

it("中間期限は配置から完了日を数え、余裕を使わない妥当な期限も通す", () => {
  const plan = simple({
    days: [day(0, { capacity }), day(1, { capacity })],
    tasks: [task("b", at(21, 0, 1), { ...action("b", 25, 1), goalId: "first" })],
  });
  const result = projectSchedule(plan);
  const [goal] = result.decision.milestones;
  if (!goal) throw new Error("工程がありません");
  expect(goal.slackDays).toBe(1);
  goal.latestDay = plan.date;
  goal.slackDays = 0;
  expect(verifyDecision(plan, result)).toEqual([]);
  goal.plannedDay = null;
  expect(verifyDecision(plan, result)).toContainEqual({ date: plan.date, kind: "milestone", taskId: "b", goalId: "first" });
  goal.plannedDay = plan.date;
  goal.latestDay = day(2).date;
  goal.slackDays = 2;
  expect(verifyDecision(plan, result)).toContainEqual({ date: plan.date, kind: "milestone", taskId: "b", goalId: "first" });
});
