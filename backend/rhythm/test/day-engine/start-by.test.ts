import { expect, it } from "vitest";
import { decideDay, projectSchedule, verifyDecision, type EngineInput } from "../../src/index.js";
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
