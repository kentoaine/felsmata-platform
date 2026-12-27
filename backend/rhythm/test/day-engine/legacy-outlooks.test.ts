import { expect, it } from "vitest";
import { estimateCapacity, legacyCapacity, projectCapacity, projectSchedule, verifyDecision } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

const short = legacyCapacity({ rest: "short" });
const whole = (minutes: number, order = 0) => ({ ...action("a", minutes, 3, order), splittable: false });

it.each([
  { name: "記録なし", capacity: legacyCapacity({ rest: "unknown" }), offset: 0 },
  { name: "ふだんどおり", capacity: legacyCapacity({ rest: "usual" }), offset: 0 },
  { name: "昨夜は短い", capacity: short, offset: 1 },
  { name: "新入力で信号なし", capacity: estimateCapacity({ version: 1 }), offset: 0 },
])("$name の朝、分けられない重い作業を締切までに丸ごと置く", ({ capacity, offset }) => {
  const days = Array.from({ length: 7 }, (_, i) => day(i, {
    capacity: projectCapacity(capacity, i),
    free: [window(at(9, 0, i), 180), window(at(13, 0, i), 240), window(at(19, 0, i), 120)],
  }));
  for (const minutes of [30, 45]) {
    const plan = input({ days, tasks: [task("a", at(17, 0, 3), whole(minutes))] });
    const result = projectSchedule(plan);
    expect(result.decision.outlooks).toMatchObject([{ outlook: "ok", shortageMinutes: 0, remedies: [] }]);
    expect([result.decision, ...result.futureDecisions].flatMap(d => d.blocks)).toMatchObject([
      { actionId: "a0", ...window(at(9, 0, offset), minutes) },
    ]);
    expect(verifyDecision(plan, result)).toEqual([]);
  }
});

it.each([30, 45])("短眠が締切当日なら未配置の%d分を知らせ、翌日への延長を提案する", minutes => {
  const plan = input({ days: [day(0, { capacity: short }), day(1)], tasks: [task("a", at(17), whole(minutes))] });
  const result = projectSchedule(plan);
  expect(result.decision.blocks).toEqual([]);
  expect(result.decision.outlooks).toMatchObject([{ outlook: "short", shortageMinutes: minutes, remedies: ["split", "ask"] }]);
  expect(result.decision.alternatives).toContainEqual({
    kind: "deadline", taskId: "a", extendDays: 1, resolves: true, shortageAfter: 0,
  });
  expect(verifyDecision(plan, result)).toEqual([]);
});

it("明日の高い帯に片方しか入らなければ、残る45分を不足に含めて相談する", () => {
  const tomorrow = day(1, { free: [window(at(9, 0, 1), 60), window(at(13, 0, 1), 120)] });
  const plan = input({
    days: [day(0, { capacity: short }), tomorrow, day(2)],
    tasks: [task("a", at(15, 0, 1), whole(45), whole(45, 1))],
  });
  const result = projectSchedule(plan);
  expect(result.decision.outlooks).toMatchObject([{ outlook: "short", shortageMinutes: 45 }]);
  expect(result.decision.outlooks[0]?.remedies).toContain("ask");
  expect(result.decision.alternatives).toContainEqual({
    kind: "deadline", taskId: "a", extendDays: 1, resolves: true, shortageAfter: 0,
  });
  expect(verifyDecision(plan, result)).toEqual([]);
});

it.each(["ok", "tight"] as const)("空きが十分でも、実際の枠を消した旧入力の%sを検出する", outlook => {
  const plan = input({ days: [day(), day(1)], tasks: [task("a", at(17, 0, 1), whole(45))] });
  const result = projectSchedule(plan);
  const placed = [result.decision, ...result.futureDecisions].flatMap(d => d.blocks);
  expect(placed.reduce((sum, b) => sum + (b.end - b.start) / minute, 0)).toBe(45);
  const outlooks = result.decision.outlooks.map(o => ({ ...o, outlook, shortageMinutes: 0 }));
  const decision = { ...result.decision, outlooks, blocks: [] };
  expect(verifyDecision(plan, { decision, futureDecisions: [] })).toContainEqual({
    date: plan.date, kind: "outlook", taskId: "a",
  });
});
