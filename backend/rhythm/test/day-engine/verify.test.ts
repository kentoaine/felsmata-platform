import { expect, it } from "vitest";
import { decideDay, estimateCapacity, verifyDecision, type Placed } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1, subjective: { at: "2026-12-07T08:00:00+09:00", level: "good" } });
const first = action("a", 50, 3);
const second = action("a", 30, 1, 1);
second.demand.physical = 3;
const engine = input({
  days: [day(0, { capacity }), day(1, { capacity })],
  tasks: [task("a", at(14, 0, 1), first, second)],
});
const decision = decideDay(engine);

function block(actionId: string, start: number, duration: number): Placed {
  return {
    ...window(start, duration), taskId: "a", actionId, title: actionId, need: 1, agreed: false,
    part: { index: 1, more: false }, reasons: [], starter: false,
  };
}

it("推定結果やブロック上の負荷を信用せず、消化済みと元の要求を合わせて3上限を検査する", () => {
  const blocks = [block("a0", at(9), 50), block("a1", at(10), 30)];
  expect(verifyDecision({
    ...engine, doneMinutesToday: 240, doneHeavyMinutesToday: { cognitive: 150, physical: 170 },
  }, { ...decision, blocks, usedMinutes: 0, limitMinutes: 800 })).toEqual([
    { date: engine.date, kind: "daily_limit", excessMinutes: 20 },
    { date: engine.date, kind: "cognitive_limit", excessMinutes: 20 },
    { date: engine.date, kind: "physical_limit", excessMinutes: 20 },
  ]);
});

it("日をまたぐ分割を認め、途中の行動を飛ばした配置と翌日の締切超過を別々に検出する", () => {
  const today = { ...decision, blocks: [block("a0", at(9), 25)] };
  const tomorrow = { ...decision, blocks: [block("a0", at(9, 0, 1), 25), block("a1", at(10, 0, 1), 30)] };
  expect(verifyDecision(engine, { decision: today, futureDecisions: [tomorrow] })).toEqual([]);
  const bad = { ...tomorrow, blocks: [block("a1", at(13, 40, 1), 30)] };
  expect(verifyDecision(engine, { decision: today, futureDecisions: [bad] })).toEqual([
    { date: day(1).date, kind: "deadline", actionId: "a1" },
    { date: day(1).date, kind: "order", actionId: "a1" },
  ]);
});

it("空きからはみ出す配置、作業同士の重なり、元気でも残す就寝前30分を検出する", () => {
  const blocks = [block("a0", at(20, 30), 50), block("a1", at(21), 30)];
  const days = [day(0, { capacity, windDown: at(21, 55), free: [window(at(9), 120), window(at(20, 40), 60)] })];
  expect(verifyDecision({ ...engine, days }, { ...decision, blocks })).toEqual([
    { date: engine.date, kind: "busy", actionId: "a0" },
    { date: engine.date, kind: "overlap", actionId: "a1" },
    { date: engine.date, kind: "wind_down", actionId: "a1" },
  ]);
});

it("前日の作業終了時刻ちょうどまでは許し、翌日の締切より早い作業期限の超過も検出する", () => {
  const tasks = engine.tasks.map(t => ({ ...t, workUntil: at(20) }));
  const check = (start: number) => verifyDecision({ ...engine, tasks }, { ...decision, blocks: [block("a0", start, 50)] });
  expect(check(at(19, 10))).toEqual([]);
  expect(check(at(19, 11))).toEqual([{ date: engine.date, kind: "deadline", actionId: "a0" }]);
});

it("過去の空きへ新しい行動を差し込まず、開始指定のある進行中の行動と場所の制約を区別する", () => {
  const trial = { ...decision, blocks: [block("a0", at(9), 50)] };
  const current = { ...engine, now: at(9, 20), agreed: [{ actionId: "a0", start: at(9), minutes: 50 }] };
  const busy = [{ date: engine.date, kind: "busy", actionId: "a0" }];
  expect(verifyDecision(current, trial)).toEqual(busy);
  trial.blocks = trial.blocks.map(b => ({ ...b, agreed: true }));
  expect(verifyDecision(current, trial)).toEqual([]);
  expect(verifyDecision({
    ...current, tasks: [task("a", at(14, 0, 1), { ...first, place: "work" }, second)],
    places: [{ ...window(at(9), 30), kind: "home" }],
  }, trial)).toEqual(busy);
});
