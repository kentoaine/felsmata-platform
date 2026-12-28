import { expect, it } from "vitest";
import { planDayStart, projectWork, verifyDecision, type EngineInput } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";
import { student } from "./student.js";

const draft = { ...action("a", 20, 1), splittable: false };
const paper = task("a", at(17), draft);
const tentative = (start: number, actionId = draft.id, partIndex = 1) => ({ actionId, partIndex, start });

function checked(plan: EngineInput) {
  const projection = projectWork(plan);
  expect(verifyDecision(plan, projection)).toEqual([]);
  return projection;
}

it("新たに朝が空いても同点なら見せた開始時刻を保ち、使えなければ最も近い枠を選ぶ", () => {
  const previous = [tentative(at(11))];
  const plan = input({ tasks: [paper], days: [day(0, { previous })] });
  const same = checked(plan).decision;
  expect(same.blocks[0]?.start).toBe(at(11));
  expect(same.movedTentativeBlocks).toBe(0);
  const free = [window(at(8), 160), window(at(11, 20), 100)];
  const moved = checked({ ...plan, days: [day(0, { previous, free })] }).decision;
  expect(moved.blocks[0]?.start).toBe(at(11, 20));
  expect(moved.movedTentativeBlocks).toBe(1);
});

it("予定を一つ追加しても、別の日に見せた最初の開始はそのまま", () => {
  const later = { ...task("b", at(18, 0, 1), action("b", 25, 1)), notBefore: at(8, 0, 1) };
  const today = day(0, { previous: [tentative(at(10))] });
  const tomorrow = day(1, { previous: [tentative(at(11, 30, 1), "b0")] });
  const plan = input({ tasks: [paper, later], days: [today, tomorrow] });
  const before = checked(plan);
  const after = checked({ ...plan, days: [day(0, { previous: today.previous,
    free: [window(at(8), 90), window(at(10, 30), 300)] }), tomorrow] });
  expect(before.decision.movedTentativeBlocks).toBe(0);
  expect(after.decision.movedTentativeBlocks).toBe(1);
  expect(after.futureDecisions[0]?.blocks[0]?.start).toBe(at(11, 30, 1));
  expect(after.futureDecisions[0]?.blocks).toEqual(before.futureDecisions[0]?.blocks);
});

it("前の時刻に合わせると他の締切に足りなければ、先に動かして両方を収める", () => {
  const other = { ...task("b", at(10, 38), { ...action("b", 30, 1), splittable: false }), notBefore: at(10) };
  const tasks = [{ ...paper, dueAt: at(10, 25) }, other];
  const plan = input({ tasks, days: [day(0, { previous: [tentative(at(10))] })] });
  const { decision } = checked(plan);
  expect(decision.blocks[0]?.start).toBeLessThan(at(10));
  expect(decision.blocks[1]).toMatchObject({ actionId: "b0" });
  expect(decision.blocks[1]?.end).toBeLessThanOrEqual(at(10, 38));
  expect(decision.outlooks.map(row => row.shortageMinutes)).toEqual([0, 0]);
  expect(decision.movedTentativeBlocks).toBe(1);
});

it("合意と本人の時間帯の希望を優先し、就寝の境界を越えない", () => {
  const agreed = [{ actionId: "b0", start: at(12), minutes: 20 }];
  const tasks = [paper, task("b", at(17), action("b", 20, 1))];
  const times = { 1: { suits: [window(at(9), 60)], avoid: [] } };
  const days = [day(0, { previous: [tentative(at(12))] })];
  const { decision } = checked(input({ tasks, agreed, times, days }));
  expect(decision.blocks[0]?.start).toBe(at(9, 40));
  expect(decision.blocks[0]?.reasons).toContainEqual({ kind: "suits_time" });
  expect(decision.blocks[1]).toMatchObject({ actionId: "b0", start: at(12), agreed: true });
  expect(decision.movedTentativeBlocks).toBe(1);
  const evening = day(0, { windDown: at(20), previous: [tentative(at(20))] });
  const late = checked(input({ tasks: [{ ...paper, dueAt: at(22) }], days: [evening] }));
  expect(late.decision.blocks[0]?.end).toBeLessThanOrEqual(at(20) - 5 * minute);
  expect(late.decision.movedTentativeBlocks).toBe(1);
});

it("分割した枠は回ごとに照合し、新規の枠を移動に数えない", () => {
  const days = [day(0, { previous: [tentative(at(9)), tentative(at(11), "a0", 2)] })];
  const tasks = [task("a", at(17), action("a", 80, 1)), task("b", at(18), action("b", 15, 1))];
  const { decision } = checked(input({ tasks, days }));
  expect(decision.blocks.filter(b => b.actionId === "a0").map(b => b.start)).toEqual([at(9), at(11)]);
  expect(decision.movedTentativeBlocks).toBe(0);
});

it("先読み内で仮の枠が別の日に移ったら、前の枠を一度だけ数える", () => {
  const days = [day(), day(1), day(2, { previous: [tentative(at(10, 0, 2))] })];
  const { decision, futureDecisions } = checked(input({ tasks: [paper], days }));
  expect(futureDecisions.flatMap(d => d.blocks)).toHaveLength(0);
  expect(decision.movedTentativeBlocks).toBe(1);
});

it.each(["usual", "very_short", "unknown"] as const)("軽い作業を頼まれた日の負荷、締切、着手日を保つ %s", rest => {
  const plan = { ...student(at(8), rest), ease: { lighterUntil: at(10) } };
  const original = checked(plan);
  const before = [original.decision, ...original.futureDecisions];
  const days = plan.days.map((d, i) => ({
    ...d, previous: before[i]?.blocks.filter(b => !b.agreed && (i === 0 || b.part.index === 1))
      .map(b => tentative(b.start + 35 * minute, b.actionId, b.part.index)),
  }));
  const updated = checked({ ...plan, days });
  expect(updated.decision.startBy).toEqual(original.decision.startBy);
  expect(updated.decision.outlooks).toEqual(original.decision.outlooks);
  const work = (day: typeof original.decision) => day.blocks
    .map(b => [b.actionId, b.part.index, b.end - b.start, b.need, b.starter]).sort();
  expect([updated.decision, ...updated.futureDecisions].map(work)).toEqual(before.map(work));
});

it.each(["usual", "very_short"] as const)("示した着手日が日ごとに全量を配置し直した最後の日と一致する %s", rest => {
  const plan = student(at(8), rest);
  const { decision } = checked(plan);
  const shortage = new Map(decision.outlooks.map(row => [row.taskId, row.shortageMinutes]));
  const scheduled = decision.startBy.filter(start => start.day);
  expect(scheduled.length).toBeGreaterThan(0);
  for (const { taskId, day } of scheduled) {
    const last = [...plan.days].reverse().find(d => {
      const notBefore = planDayStart(d.date, plan.timeZone);
      const tasks = plan.tasks.map(t => t.id === taskId ? { ...t, notBefore } : t);
      const trial = checked({ ...plan, tasks });
      return trial.decision.outlooks.every(row => row.shortageMinutes <= (shortage.get(row.taskId) ?? 0));
    });
    expect(day).toBe(last?.date);
  }
});
