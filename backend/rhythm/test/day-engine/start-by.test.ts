import { ok } from "node:assert/strict";
import { expect, it } from "vitest";
import { decideDay, planDayStart, projectSchedule, projectWork, verifyDecision, type EngineInput } from "../../src/index.js";
import { action, at, date, day, input, task, window } from "./fixtures.js";

const report = task("report", at(17, 0, 4),
  { ...action("report", 25), splittable: false },
  { ...action("report", 25, 2, 1), splittable: false });

function week(...available: number[]) {
  return input({
    days: Array.from({ length: 5 }, (_, i) => day(i, { free: available.includes(i) ? [window(at(9, 0, i), 49)] : [] })),
    tasks: [report],
  });
}

function starts(plan: EngineInput) {
  const projection = projectSchedule(plan);
  expect(verifyDecision(plan, projection)).toEqual([]);
  return projection.decision.startBy;
}

function shortagesFrom(plan: EngineInput, taskId: string, date: string) {
  const notBefore = planDayStart(date, plan.timeZone);
  const tasks = plan.tasks.map(t => t.id === taskId ? { ...t, notBefore: Math.max(notBefore, t.notBefore ?? -Infinity) } : t);
  const delayed = { ...plan, tasks };
  const projection = projectWork(delayed);
  expect(verifyDecision(delayed, projection)).toEqual([]);
  return projection.decision.outlooks.map(row => row.shortageMinutes);
}

it.each([
  [2, 10, 40, 21], [4, 24, 40, 21], [5, 40, 30, 21], [6, 36, 45, 21], [8, 60, 30, 43],
])("%i課題・%i行動で、全課題にそれぞれ置き直しても不足しない日を示す", (count, total, minutes, horizon) => {
  const days = Array.from({ length: horizon }, (_, i) => day(i, {
    free: i % 7 >= 5 ? [window(at(10, 0, i), 180), window(at(14, 0, i), 180)] : [window(at(19, 0, i), 180)],
  }));
  const tasks = Array.from({ length: count }, (_, i) => {
    const id = "k" + String(i);
    const length = Math.floor(total / count) + Number(i < total % count);
    return task(id, at(17, 0, 4 + 3 * i), ...Array.from({ length }, (_, j) => action(id, minutes, j % 2 ? 2 : 3, j)));
  });
  const plan = input({ days, tasks });
  const { outlooks, startBy, incompleteStartByTaskIds } = decideDay(plan);
  expect(outlooks.map(o => o.outlook)).toEqual(tasks.map(() => "ok"));
  expect(startBy.map(s => s.taskId)).toEqual(tasks.map(t => t.id));
  expect(startBy.map(s => s.state)).toEqual(tasks.map(() => "ahead"));
  expect(incompleteStartByTaskIds).toBeUndefined();
  for (const start of startBy) {
    ok(start.day);
    expect(shortagesFrom(plan, start.taskId, start.day)).toEqual(tasks.map(() => 0));
  }
});

it("42日先が締切の8課題・60行動で、全課題の最初の合意が明日ならそれ以降には延ばさない", () => {
  const tasks = Array.from({ length: 8 }, (_, i) => {
    const id = "k" + String(i);
    const actions = Array.from({ length: i < 4 ? 8 : 7 }, (_, j) => action(id, 15, 1, j));
    return { ...task(id, at(17, 0, 42), ...actions), notBefore: at(9, 0, 1) };
  });
  const agreed = tasks.map(({ id }, i) => ({ actionId: id + "0", start: at(9 + i, 0, 1), minutes: 15 }));
  const days = Array.from({ length: 43 }, (_, i) => day(i, i === 1 ? { agreed } : {}));
  expect(starts(input({ days, tasks }))).toEqual(tasks.map(t => ({ taskId: t.id, day: "2026-12-08", state: "ahead" })));
});

it("来週の合意枠から始めて残りも収まるなら、今日の着手を求めない", () => {
  const agreed = [{ actionId: "a0", start: at(9, 0, 7), minutes: 20 }];
  const days = [120, 60, 135, 0, 120, 120, 135, 120, 120, 120, 120, 120, 120, 120]
    .map((minutes, i) => day(i, { free: minutes ? [window(at(9, 0, i), minutes)] : [], agreed: i === 7 ? agreed : [] }));
  const plan = input({ days, tasks: [
    task("b", at(12, 0, 8), action("b", 40, 1), action("b", 25, 2, 1)),
    task("a", at(10, 0, 13), action("a", 50), action("a", 30, 2, 1)),
  ] });
  expect(shortagesFrom(plan, "a", "2026-12-14")).toEqual([0, 0]);
  expect(starts(plan)).toContainEqual({ taskId: "a", state: "ahead", day: "2026-12-14" });
});

it("火曜と木曜は収まり、水曜と金曜は不足するなら、木曜の置き直しを確かめて示す", () => {
  const days = [85, 115, 80, 40, 100, 0].map((minutes, i) => day(i, { free: minutes ? [window(at(9, 0, i), minutes)] : [] }));
  const plan = input({ days, tasks: [
    task("a", at(10, 0, 4), action("a", 30), { ...action("a", 40, 3, 1), splittable: false },
      { ...action("a", 35, 3, 2), splittable: false }),
    task("b", at(14, 0, 5), action("b", 45, 1)),
  ] });
  expect(shortagesFrom(plan, "b", "2026-12-08")).toEqual([0, 0]);
  expect(shortagesFrom(plan, "b", "2026-12-09")).toEqual([35, 0]);
  expect(shortagesFrom(plan, "b", "2026-12-10")).toEqual([0, 0]);
  expect(shortagesFrom(plan, "b", "2026-12-11")).toEqual([0, 15]);
  expect(starts(plan)).toContainEqual({ taskId: "b", state: "ahead", day: "2026-12-10" });
});

it("2週間の途中で別の課題が入らなくても、その後に両方が収まる日を確かめる", () => {
  const days = [45, 20, 20, 35, 35, 25, 55, 15, 50, 50, 20, 25, 20, 20, 15]
    .map((minutes, i) => day(i, { free: [window(at(9, 0, i), minutes)] }));
  const plan = input({ days, tasks: [
    task("a", at(17, 0, 14), action("a", 50, 3), { ...action("a", 15, 2, 1), splittable: false }),
    task("b", at(17, 0, 13), { ...action("b", 35, 3), splittable: false }, action("b", 50, 2, 1)),
  ] });
  expect(shortagesFrom(plan, "a", "2026-12-11")).toEqual([0, 0]);
  expect(shortagesFrom(plan, "a", "2026-12-13")).toEqual([85, 0]);
  expect(shortagesFrom(plan, "a", "2026-12-15")).toEqual([0, 0]);
  expect(shortagesFrom(plan, "a", "2026-12-16")).toEqual([0, 33]);
  expect(starts(plan)).toContainEqual({ taskId: "a", state: "ahead", day: "2026-12-15" });
});

it("金曜17時までに2枠必要なら木曜、木曜が埋まれば水曜が最後の着手日", () => {
  expect(starts(week(0, 2, 3, 4))).toEqual([{ taskId: "report", day: "2026-12-10", state: "ahead" }]);
  expect(starts(week(0, 2, 4))).toEqual([{ taskId: "report", day: "2026-12-09", state: "ahead" }]);
});

it("今日が最後の課題は最初の一歩を置き、理由を先頭の枠と次の案に出す", () => {
  const plan = week(0, 4);
  const result = decideDay(plan);
  expect(result.startBy).toEqual([{ taskId: "report", day: date, state: "today" }]);
  expect(result.blocks[0]?.actionId).toBe("report0");
  expect(result.blocks[0]?.reasons).toContainEqual({ kind: "start_today" });
  expect(result.next).toMatchObject({ block: result.blocks[0] });
});

it("不足、先読みの欠け、予定が未確認のときは日付を出さない", () => {
  const plan = week(0, 2, 3, 4);
  for (const change of [week(4), { ...plan, horizonComplete: false }, { ...plan, calendarChecked: false },
    { ...plan, tasks: [{ ...report, horizonComplete: false }] }]) {
    expect(starts(change)).toEqual([{ taskId: "report", day: null, state: "unknown" }]);
  }
});

it("着手済みは日付を出さず、締切のない作業は対象にしない", () => {
  const plan = week(0, 3, 4);
  expect(starts({ ...plan, tasks: [{ ...report, started: true }, task("other", null, action("other"))] }))
    .toEqual([{ taskId: "report", day: null, state: "started" }]);
});

it("別の締切を押し出す日まで遅らせず、先に合意した開始時刻も動かさない", () => {
  const plan = week(0, 2, 3, 4);
  const other = { ...task("other", at(18, 0, 4), { ...action("other"), splittable: false }), notBefore: at(9, 0, 4) };
  const result = decideDay({ ...plan, tasks: [report, other] });
  expect(result.outlooks.map(o => o.shortageMinutes)).toEqual([0, 0]);
  expect(result.startBy).toContainEqual({ taskId: "report", day: "2026-12-09", state: "ahead" });
  const fixed = { actionId: "report0", start: at(9), minutes: 25 };
  const agreed = decideDay({ ...plan, agreed: [fixed] });
  expect(agreed.blocks[0]).toMatchObject({ actionId: fixed.actionId, start: fixed.start, agreed: true });
  expect(agreed.startBy).toEqual([{ taskId: "report", day: date, state: "today" }]);
});

it("探索を打ち切るときは近い締切を先に調べ、残りは日付を伏せて区別する", () => {
  const tasks = Array.from({ length: 30 }, (_, i) => {
    const id = "t" + String(i);
    return task(id, at(17, 0, 30 - i), action(id, 10, 1));
  });
  const days = Array.from({ length: 31 }, (_, i) => day(i));
  const { startBy, incompleteStartByTaskIds } = decideDay(input({ days, tasks }));
  expect(startBy[0]).toEqual({ taskId: "t29", state: "ahead", day: "2026-12-08" });
  expect(incompleteStartByTaskIds).toContain("t0");
  expect(startBy.filter(s => s.state === "unknown").map(s => s.taskId)).toEqual(incompleteStartByTaskIds);
  expect(startBy.at(-1)).toEqual({ taskId: "t0", day: null, state: "unknown" });
});
