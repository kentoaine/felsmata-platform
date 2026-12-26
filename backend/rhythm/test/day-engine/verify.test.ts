import { expect, it } from "vitest";
import { decideDay, estimateCapacity, legacyCapacity, projectSchedule, verifyDecision, type Placed } from "../../src/index.js";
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
    { date: day(1).date, kind: "invalid_block", actionId: "a1" },
    { date: engine.date, kind: "outlook", taskId: "a" },
  ]);
});

it("空きからはみ出す配置、作業同士の重なり、元気でも残す就寝前30分を検出する", () => {
  const blocks = [block("a0", at(20, 30), 50), block("a1", at(21), 30)];
  const days = [day(0, { capacity, windDown: at(21, 55), free: [window(at(9), 120), window(at(20, 40), 60)] })];
  expect(verifyDecision({ ...engine, days }, { ...decision, blocks })).toEqual([
    { date: engine.date, kind: "busy", actionId: "a0" },
    { date: engine.date, kind: "invalid_block", actionId: "a0" },
    { date: engine.date, kind: "overlap", actionId: "a1" },
    { date: engine.date, kind: "wind_down", actionId: "a1" },
    { date: engine.date, kind: "invalid_block", actionId: "a1" },
  ]);
});

it("前日の作業終了時刻ちょうどまでは許し、翌日の締切より早い作業期限の超過も検出する", () => {
  const tasks = [{ ...task("a", at(14, 0, 1), action("a", 50, 1)), workUntil: at(20) }];
  const plan = { ...engine, tasks };
  const check = (start: number) => verifyDecision(plan, { ...decideDay(plan), blocks: [block("a0", start, 50)] });
  expect(check(at(19, 10))).toEqual([]);
  expect(check(at(19, 11))).toEqual([{ date: engine.date, kind: "deadline", actionId: "a0" }]);
});

it("過去の空きへ新しい行動を差し込まず、開始指定のある進行中の行動と場所の制約を区別する", () => {
  const trial = { ...decision, blocks: [block("a0", at(9), 50)] };
  const current = { ...engine, now: at(9, 20), agreed: [{ actionId: "a0", start: at(9), minutes: 50 }] };
  const busy = [{ date: engine.date, kind: "busy", actionId: "a0" }];
  expect(verifyDecision(current, trial)).toEqual([...busy, { date: engine.date, kind: "invalid_block", actionId: "a0" }]);
  trial.blocks = trial.blocks.map(b => ({ ...b, agreed: true }));
  expect(verifyDecision(current, trial)).toEqual([]);
  expect(verifyDecision({
    ...current, tasks: [task("a", at(14, 0, 1), { ...first, place: "work" }, second)],
    places: [{ ...window(at(9), 30), kind: "home" }],
  }, trial)).toEqual(busy);
});

it("旧入力で合意済みの着手だけを置くとき、表示理由が2件に収まらなくても必須分を認める", () => {
  const low = legacyCapacity({ rest: "very_short", recoveryLow: true, ease: true });
  const heavy = { ...action("a", 10, 3), demand: { ...first.demand, physical: 3 as const } };
  const plan = input({
    days: [day(0, { capacity: low })], tasks: [task("a", at(18), heavy)],
    agreed: [{ actionId: "a0", start: at(10), minutes: 10 }], doneMinutesToday: 135,
    doneHeavyMinutesToday: { cognitive: 81, physical: 81 },
  });
  const schedule = projectSchedule(plan);
  expect(schedule.decision.blocks.map(b => b.reasons)).toEqual([[{ kind: "agreed" }, { kind: "starter" }]]);
  expect(verifyDecision(plan, schedule)).toEqual([]);
  const blocks = schedule.decision.blocks.map(b => ({ ...b, reasons: [] }));
  expect(verifyDecision(plan, { ...schedule.decision, blocks })).toEqual([]);
});

it("旧入力の24時間以内の締切でも、翌日で足りる180分を理由の書き換えで上限から除外できない", () => {
  const plan = input({
    now: at(13), days: [day(), day(1, { capacity: day().capacity, dayStart: at(4, 0, 1), free: [window(at(4, 0, 1), 540)] })],
    tasks: [task("a", at(13, 0, 1), action("a", 180, 1))], doneMinutesToday: 300,
  });
  for (const kind of ["over_avoid", "must_today"] as const) {
    const blocks = [13, 14, 15, 16].map(h => ({ ...block("a0", at(h), 45), reasons: [{ kind }] }));
    expect(verifyDecision(plan, { ...decision, blocks })).toContainEqual({
      date: plan.date, kind: "daily_limit", excessMinutes: 180,
    });
  }
});

it("当日期限でも、避ける指定のない枠に over_avoid を偽装できない", () => {
  const plan = input({ tasks: [task("a", at(21), action("a", 250, 3))], doneMinutesToday: 300 });
  const blocks = [9, 10, 11, 12].map(h => ({ ...block("a0", at(h), 45), reasons: [{ kind: "over_avoid" as const }] }));
  expect(verifyDecision(plan, { ...decision, blocks })).toContainEqual({ date: plan.date, kind: "invalid_block", actionId: "a0" });
  expect(verifyDecision(plan, projectSchedule(plan))).toEqual([]);
});

it("空きの重複や申告分数で上限を水増しさせず、実際の180分の65%を使う", () => {
  const plan = input({
    tasks: [task("a", at(21), action("a", 150, 1))],
    days: [day(0, { capacity, free: [window(at(10), 120), window(at(9), 120)], freeMinutes: 600 })],
  });
  const blocks = [9, 10, 11].map(h => block("a0", at(h), 50));
  const schedule = projectSchedule(plan);
  expect(verifyDecision(plan, { ...schedule.decision, blocks })).toEqual([{ date: plan.date, kind: "daily_limit", excessMinutes: 33 }]);
  expect(schedule.decision.limitMinutes).toBe(117);
  expect(verifyDecision(plan, schedule)).toEqual([]);
});

it("就寝前の余白へ伸びた空き時間を新入力の上限に数えない", () => {
  const days = [day(0, { capacity, free: [window(at(19), 240)], windDown: at(22, 30) })];
  const plan = input({ days, tasks: [task("a", at(23), action("a", 150, 1))] });
  const schedule = projectSchedule(plan);
  expect(schedule.decision.limitMinutes).toBe(117);
  expect(schedule.decision.usedMinutes).toBeLessThanOrEqual(117);
  expect(verifyDecision(plan, schedule)).toEqual([]);
});

it("連続50分の後は行動を替えても10分の休憩が要る。単体で分けられない60分は認める", () => {
  const plan = input({ tasks: [task("a", at(21), action("a", 40, 1), action("a", 20, 1, 1))], days: [day(0, { capacity })] });
  for (const gap of [0, 9, 10]) {
    const blocks = [block("a0", at(9), 40), block("a1", at(9, 40 + gap), 20)];
    expect(verifyDecision(plan, { ...decision, blocks })).toEqual(gap === 10 ? [] : [{ date: plan.date, kind: "break", actionId: "a1" }]);
  }
  const tasks = [task("a", at(21), { ...action("a", 60, 1), splittable: false })];
  expect(verifyDecision({ ...plan, tasks }, { ...decision, blocks: [block("a0", at(9), 60)] })).toEqual([]);
});

it("辞退の終わりまでは待つ。開始時刻だけが一致する長すぎる合意で過去に置けない", () => {
  const current = { ...engine, now: at(9, 20), agreed: [{ actionId: "a0", start: at(9), minutes: 20 }] };
  const blocks = [{ ...block("a0", at(9), 50), agreed: true }];
  expect(verifyDecision(current, { ...decision, blocks })).toContainEqual({ date: engine.date, kind: "busy", actionId: "a0" });
  const plan = { ...engine, declined: [{ actionId: "a0", until: at(10) }] };
  for (const h of [9, 10]) {
    expect(verifyDecision(plan, { ...decision, blocks: [block("a0", at(h), 50)] }))
      .toEqual(h === 10 ? [] : [{ date: engine.date, kind: "order", actionId: "a0" }]);
  }
});

it("寝不足の日は重い作業を60分離す。表示上の負荷や時間帯を書き換えても変わらない", () => {
  const days = [day(0, { capacity: legacyCapacity({ rest: "very_short" }) })];
  const plan = input({ days, tasks: [task("a", at(21), action("a", 40, 3))] });
  for (const gap of [10, 59, 60]) {
    const blocks = [block("a0", at(10), 20), block("a0", at(10, 20 + gap), 20)];
    expect(verifyDecision(plan, { ...decision, blocks, bands: [] })).toEqual(gap === 60 ? [] : [
      { date: plan.date, kind: "break", actionId: "a0" },
    ]);
  }
});

it("余力の帯を超えた直後は軽い作業に替えても休憩を取る", () => {
  const plan = input({ days: [day(0, { capacity })], tasks: [task("a", at(21), action("a", 20, 3), action("a", 10, 1, 1))] });
  const blocks = [block("a0", at(13), 20), block("a1", at(13, 20), 10)];
  expect(verifyDecision(plan, { ...decision, blocks, bands: [] })).toEqual([{ date: plan.date, kind: "break", actionId: "a1" }]);
});

it.each([
  {
    name: "翌朝に空きが50分あっても高い帯は20分しかなく、分けられない45分は今日が最後",
    now: at(12), capacity: day().capacity, lengths: [50, 40, 20],
    tasks: [task("a", at(9, 0, 1), { ...action("a", 45, 3), splittable: false })], agreed: [], minutes: 45,
  },
  {
    name: "入らない先の作業の長さを次の締切の必須分から引かない",
    now: at(13), capacity: legacyCapacity({ rest: "usual", ease: true }), lengths: [155, 120, 20],
    tasks: [task("a", at(11, 0, 1), action("a", 45, 2), action("a", 45, 1, 1)),
      task("b", at(9, 0, 1), { ...action("b", 75, 3), splittable: false })], agreed: [], minutes: 45,
  },
  {
    name: "軽い作業の合意を消化しても、重い作業の必須分は減らない",
    now: at(17), capacity: legacyCapacity({ rest: "usual", recoveryLow: true }), lengths: [175, 90, 60],
    tasks: [task("a", at(13, 0, 1), action("a", 95, 3)),
      task("b", at(17, 0, 1), action("b", 50, 2), action("b", 60, 3, 1), { ...action("b", 10, 1, 2), splittable: false })],
    agreed: [{ actionId: "b0", start: at(17, 30), minutes: 25 }], minutes: 75,
  },
])("旧入力の上限消化後でも正しい必須分を通す。$name", ({ now, capacity, lengths, tasks, agreed, minutes }) => {
  const free = lengths.map((length, i) => window(at(i === 0 ? 8 : 9 + 3 * i, 0, 1), length));
  const plan = input({ now, tasks, agreed, days: [day(0, { capacity }), day(1, { free })],
    doneMinutesToday: 300, doneHeavyMinutesToday: { cognitive: 180, physical: 180 } });
  const schedule = projectSchedule(plan);
  expect(schedule.decision.usedMinutes).toBe(300 + minutes);
  expect(verifyDecision(plan, schedule)).toEqual([]);
  expect(verifyDecision(plan, schedule.decision)).toEqual([]);
});
