import { expect, it } from "vitest";
import { decideDay, estimateCapacity, legacyCapacity, planDayStart, projectSchedule, verifyDecision, type EngineTask } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

const due = at(17, 0, 41);
const weeks = Array.from({ length: 42 }, (_, i) => day(i));

it.each([true, false])("翌朝150分が125分の最後の機会なら前提と休憩のために今日110分進める（明示した依存 %s）", explicit => {
  const capacity = estimateCapacity({ version: 1 });
  const days = ([[210, 100], [150, 170], [70, 210]] as const).map(([am, pm], i) => day(i, {
    capacity, free: [window(at(9, 0, i), am), window(at(14, 0, i), pm)],
  }));
  const steps = [action("a", 75, 3), action("a", 50, 1, 1), { ...action("a", 125, 3, 2), splittable: false }];
  const actions = steps.map((a, i) => explicit ? { ...a, after: i ? ["a" + String(i - 1)] : [] } : a);
  const plan = input({ now: at(9), days, tasks: [task("a", at(17, 0, 2), ...actions)] });
  const result = projectSchedule(plan);
  expect(result.decision.outlooks[0]).toMatchObject({ todayMinutes: 110, shortageMinutes: 0 });
  expect(result.futureDecisions[0]?.blocks).toMatchObject([
    { actionId: "a1", end: at(9, 15, 1) }, { actionId: "a2", start: at(9, 25, 1), end: at(11, 30, 1) },
  ]);
  expect(verifyDecision(plan, result)).toEqual([]);
});

it("全期間の配置に明日の開始指定と時間の好みを使い、同じ条件での単日の結果と一致する", () => {
  const tasks = [task("a", at(20, 0, 1), action("a")), task("b", at(20, 0, 1), action("b"))];
  const agreed = [{ actionId: "a0", start: at(10, 0, 1), minutes: 25 }];
  const times = { 2: { suits: [window(at(12, 0, 1), 45)], avoid: [] } };
  const tomorrow = day(1, { agreed, times });
  const engine = input({ tasks, days: [day(0, { free: [] }), tomorrow, day(2)] });
  const projection = projectSchedule(engine);
  expect(projection.futureDecisions).toHaveLength(1);
  expect(projection.futureDecisions[0]).toEqual(projection.forecast(0, { tasks, agreed, times }));
  expect(projection.futureDecisions[0]?.blocks).toMatchObject([
    { actionId: "a0", agreed: true, start: at(10, 0, 1) }, { actionId: "b0", start: at(12, 0, 1) },
  ]);
});

function backlog(count: number, minutes = 25) {
  return Array.from({ length: count }, (_, i) => {
    const id = "t" + String(i).padStart(2, "0");
    return task(id, due, action(id, minutes));
  });
}

it("翌日以降の試算は各日を独立に組んだ結果と一致し、今日の体調と実績を翌日に引き継がない", () => {
  const tasks = backlog(12);
  const days = [day(0, { capacity: legacyCapacity({ rest: "usual", recoveryLow: true, ease: true }) }), ...weeks.slice(1)];
  const initial = input({
    days, tasks, doneMinutesToday: 135, doneHeavyMinutesToday: { cognitive: 45, physical: 45 }, ease: { tiredAt: at(8) },
    agreed: [{ actionId: "t000", start: at(10), minutes: 25 }], declined: [{ actionId: "t020", until: at(15, 0, 3) }],
  });
  const { decision, forecast } = projectSchedule(initial);
  expect(decision).toEqual(decideDay(initial));
  for (const i of [0, 15, 2, 40, 0]) {
    const later = days.slice(i + 1), date = day(i + 1).date;
    const work = { tasks: tasks.slice(1), agreed: [{ actionId: "t010", start: at(13, 0, i + 1), minutes: 25 }], times: {} };
    const independent = decideDay(input({
      ...work, date, days: later, now: planDayStart(date, initial.timeZone), declined: initial.declined,
    }));
    expect(forecast(i, work)).toEqual(independent);
  }
  expect(() => forecast(41, { tasks, agreed: [], times: {} })).toThrow(RangeError);
});

it("6週先の同じ作業量を30タスクに分けても、今日の目安をタスクごとに切り上げない", () => {
  const tasks = backlog(30);
  const single = task("a", due, ...tasks.map((_, i) => action("a", 25, 2, i)));
  const grouped = decideDay(input({ days: weeks, tasks: [single] }));
  const separate = decideDay(input({ days: weeks, tasks: tasks.reverse() }));
  expect(grouped.usedMinutes).toBe(25);
  expect(separate.usedMinutes).toBe(grouped.usedMinutes);
  expect(separate.blocks.map(b => b.taskId)).toEqual(["t00"]);
  expect(separate.outlooks.every(o => o.outlook === "ok")).toBe(true);
});

it("期限なしの作業を終えても次を自動で足さず、先の締切に向けた配分を保つ", () => {
  const optional = task("任意", null, action("任意", 25));
  const tasks = [...backlog(30), optional];
  const request = input({ days: weeks, tasks, now: at(12), doneMinutesToday: 25 });
  const day = decideDay({ ...request, undatedToday: { minutes: 25, completedWithoutTimer: false } });
  expect(day.blocks.map(b => b.taskId)).toEqual(["t00"]);
  expect(day.usedMinutes).toBe(50);
  const later = decideDay({ ...request, tasks: [optional], undatedToday: { minutes: 25, completedWithoutTimer: false } });
  expect(later.blocks).toEqual([]);
  const untimed = decideDay({ ...request, tasks: [optional], doneMinutesToday: 0,
    undatedToday: { minutes: 0, completedWithoutTimer: true } });
  expect(untimed.blocks).toEqual([]);
  expect(untimed.usedMinutes).toBe(0);
});

it("期限なしの合意済みの一歩と実績を合わせて控えの量を計算する", () => {
  const tasks = [task("任意", null, action("任意", 25), action("任意", 25, 2, 1))];
  const agreed = decideDay(input({ days: weeks, tasks, agreed: [{ actionId: "任意0", start: at(10), minutes: 25 }] }));
  expect(agreed.blocks).toMatchObject([{ taskId: "任意", agreed: true }]);
  const partly = decideDay({ ...input({ days: weeks, tasks }), doneMinutesToday: 10,
    undatedToday: { minutes: 10, completedWithoutTimer: false } });
  expect(partly.usedMinutes).toBe(25);
});

it("本人が選んだ枠と今日の実績を配分に含め、急ぎの作業は残す", () => {
  const tasks = backlog(30);
  const reserved = decideDay(input({
    days: weeks, tasks, agreed: [{ actionId: "t290", start: at(13), minutes: 25 }],
  }));
  expect(reserved.blocks).toMatchObject([{ taskId: "t29", agreed: true, start: at(13) }]);
  const later = input({ days: weeks, tasks: tasks.slice(1), now: at(14), doneMinutesToday: 25 });
  expect(decideDay(later).blocks).toHaveLength(0);
  const urgent = task("soon", at(14, 30), action("soon", 25));
  const revised = decideDay({ ...later, tasks: [...later.tasks, urgent] });
  expect(revised.blocks.map(b => b.taskId)).toEqual(["soon"]);
  expect(revised.usedMinutes).toBe(50);
});

it("未着手なら残りを翌日に組み直し、途中なら実績を残作業からもう一度引かない", () => {
  const plan = input({ days: weeks, tasks: [task("a", due, action("a", 120))] });
  const initial = decideDay(plan);
  expect(initial.blocks).toMatchObject([{ actionId: "a0", part: { more: true } }]);
  const missed = decideDay({ ...plan, now: at(9, 0, 1), date: day(1).date, days: weeks.slice(1) });
  expect(missed.outlooks[0]).toMatchObject({ remainingMinutes: 120, todayMinutes: 10 });
  const partial = decideDay({
    ...plan, now: at(11), doneMinutesToday: 10, tasks: [task("a", due, action("a", 110))],
  });
  expect(partial.outlooks[0]).toMatchObject({ remainingMinutes: 110, todayMinutes: 0 });
  expect(partial.usedMinutes).toBe(10);
  const last = decideDay(input({
    date: day(41).date, days: weeks.slice(41), now: at(14, 0, 41), doneMinutesToday: 10,
    tasks: [task("a", due, action("a", 110))],
  }));
  expect(last.outlooks[0]).toMatchObject({ remainingMinutes: 110, todayMinutes: 110, shortageMinutes: 0 });
  expect(last.blocks.at(-1)?.end).toBeLessThanOrEqual(due);
});

it("6週間を仮配置し、休みの日を飛ばして分割した行動を二重に数えず締切までに終える", () => {
  const days = weeks.map((d, i) => i % 7 === 6 ? day(i, { free: [] }) : d);
  let tasks: EngineTask[] = backlog(20, 120);
  let total = 0;
  const active = new Set<number>();
  for (const [i, current] of days.entries()) {
    const plan = decideDay(input({ now: at(8, 0, i), date: current.date, days: days.slice(i), tasks }));
    if (current.free.length === 0) expect(plan.blocks).toHaveLength(0);
    if (plan.usedMinutes) active.add(Math.floor(i / 7));
    expect(plan.usedMinutes).toBeLessThanOrEqual(100);
    total += plan.usedMinutes;
    const work = new Map<string, number>();
    for (const b of plan.blocks) {
      expect(b.end).toBeLessThanOrEqual(due);
      work.set(b.actionId, (work.get(b.actionId) ?? 0) + (b.end - b.start) / minute);
    }
    tasks = tasks.map(t => ({
      ...t, actions: t.actions.map(a => ({ ...a, minutes: a.minutes - (work.get(a.id) ?? 0) }))
        .filter(a => a.minutes > 0),
    })).filter(t => t.actions.length);
  }
  expect(active.size).toBe(6);
  expect(total).toBe(2400);
  expect(tasks).toEqual([]);
});

it("余裕のある日より空きの少ない日を軽くして、余白を使い切らない", () => {
  const tasks = backlog(20, 120);
  const full = decideDay(input({ days: weeks, tasks }));
  const light = day(0, { free: [window(at(9), 90)] });
  const busy = decideDay(input({ days: [light, ...weeks.slice(1)], tasks }));
  expect(busy.usedMinutes).toBeGreaterThan(0);
  expect(busy.usedMinutes).toBeLessThan(full.usedMinutes);
  expect(busy.usedMinutes).toBeLessThan(busy.limitMinutes);
});

it("余力の上限に届かない作業量でも、軽めの指定を今日の配分だけに反映する", () => {
  const plan = input({ days: weeks, tasks: backlog(20, 120) });
  const usual = decideDay(plan);
  const days = [day(0, { capacity: legacyCapacity({ rest: "usual", ease: true }) }), ...weeks.slice(1)];
  const eased = decideDay({ ...plan, days });
  expect(eased.usedMinutes).toBeGreaterThan(0);
  expect(eased.usedMinutes).toBeLessThan(usual.usedMinutes);
  expect(eased.usedMinutes).toBe(decideDay({ ...plan, days, ease: { tiredAt: at(8) } }).usedMinutes);
  expect(eased.outlooks.map(o => o.remainingMinutes)).toEqual(usual.outlooks.map(o => o.remainingMinutes));
});

it("6週先の長い行動を少しずつ全件始めず、続けられる行動を先に進める", () => {
  const plan = decideDay(input({ days: weeks, tasks: backlog(20, 120) }));
  expect(plan.usedMinutes).toBeGreaterThanOrEqual(70);
  expect(plan.usedMinutes).toBeLessThanOrEqual(80);
  expect(new Set(plan.blocks.map(b => b.taskId)).size).toBeLessThanOrEqual(2);
});

it.each([
  { rest: "very_short", ease: false }, { rest: "usual", ease: true },
] as const)("締切に余裕があり負荷を下げた日は軽い作業を選ぶ %o", ({ rest, ease }) => {
  const tasks = [task("a", due, action("a", 120, 3)), task("b", due, action("b", 25, 1))];
  const plan = input({ days: weeks, tasks });
  expect(decideDay(plan).blocks[0]?.taskId).toBe("a");
  const short = { ...plan, days: [day(0, { capacity: legacyCapacity({ rest, ease }) }), ...weeks.slice(1)] };
  expect(decideDay(short).blocks.map(b => b.taskId)).toEqual(["b"]);
  const urgent = decideDay({ ...short, tasks: [task("a", at(12), action("a", 25, 3))] });
  expect(urgent.blocks.some(b => b.taskId === "a")).toBe(true);
});

it("明日が最後の作業日でも、分かれたタスクの必須分と目安を重複して積まない", () => {
  const tasks = backlog(12).map(t => ({ ...t, dueAt: at(17, 0, 1) }));
  const result = decideDay(input({ days: weeks.slice(0, 2), tasks }));
  expect(result.usedMinutes).toBe(200);
  expect(result.outlooks.every(o => o.shortageMinutes === 0)).toBe(true);
});

it("あと2日で期限の仕事は今日の残りの余力に置き、実績分を二重に差し引かない", () => {
  const tasks = [
    task("a", at(18, 0, 2), action("a", 25, 3)),
    task("b", at(18, 0, 2), action("b", 25, 1)),
  ];
  const request = input({
    days: weeks.slice(0, 3), tasks, now: at(9, 30),
    times: { 1: { suits: [], avoid: [window(at(9, 40), 50)] } },
  });
  for (const doneMinutesToday of [0, 250]) {
    const result = decideDay({ ...request, doneMinutesToday });
    expect(result.usedMinutes).toBe(doneMinutesToday + 50);
    expect(result.blocks.map(b => b.taskId)).toEqual(["a", "b"]);
    expect(result.blocks[1]?.start).toBeGreaterThanOrEqual(at(10, 30));
  }
});

it("連続60分の最後の機会が今日なら、先行作業からそこまでを期限順に確保する", () => {
  const days = [day(), ...Array.from({ length: 5 }, (_, i) => day(i + 1, {
    free: [8, 10, 12, 14, 16].map(hour => window(at(hour, 0, i + 1), 25)),
  }))];
  const work = task("a", at(16, 0, 5), action("a"), { ...action("a", 60, 2, 1), splittable: false }, action("a", 15, 1, 2));
  const urgent = task("soon", at(8, 25), action("soon"));
  const plan = input({ days, tasks: [work, urgent] });
  const result = decideDay(plan);
  expect(result.blocks.map(b => b.actionId)).toEqual(["soon0", "a0", "a1"]);
  expect(result.outlooks).toMatchObject([{ taskId: "soon", todayMinutes: 25 }, { taskId: "a", todayMinutes: 85 }]);
  expect(result.blocks[2]?.reasons).toContainEqual({ kind: "must_today" });
  const room = decideDay({ ...plan, days: [...days.slice(0, 5), day(5)] });
  expect(room.blocks.map(b => b.actionId)).toEqual(["soon0", "a0"]);
  const missing = decideDay({ ...plan, tasks: [{ ...work, horizonComplete: false }] });
  expect(missing.outlooks[0]).toMatchObject({ outlook: "unknown", shortageMinutes: 0, todayMinutes: 25 });
});

it("最後のまとまった空きが本人の指定と重なるときは指定を守り、不足を隠さない", () => {
  const days = [day(0, { free: [window(at(9), 100)], freeMinutes: 300 }),
    ...Array.from({ length: 5 }, (_, i) => day(i + 1, { free: [window(at(9, 0, i + 1), 50)] }))];
  const work = task("a", at(16, 0, 5), action("a"), { ...action("a", 60, 2, 1), splittable: false });
  const result = decideDay(input({
    days, tasks: [work, task("b", null, action("b", 20, 1))],
    agreed: [{ actionId: "b0", start: at(9, 45), minutes: 20 }],
  }));
  expect(result.blocks.map(b => b.actionId)).toEqual(["a0", "b0"]);
  expect(result.blocks[1]).toMatchObject({ start: at(9, 45), agreed: true });
  expect(result.outlooks[0]).toMatchObject({ outlook: "short", shortageMinutes: 60 });
});

it("今日必要な量が15分でも25分の一歩を一度に終えられれば続きに分けない", () => {
  const result = decideDay(input({
    now: at(9), days: [day(0, { capacity: legacyCapacity({ rest: "unknown" }) }), day(1, { free: [window(at(9, 0, 1), 25)] })],
    tasks: [task("a", at(17, 0, 1), action("a", 25, 3))],
  }));
  expect(result.blocks).toMatchObject([{ start: at(9), end: at(9, 25), part: { more: false } }]);
});

it("後続の連続60分が入る唯一の空きを先行作業の好みの時刻で塞がない", () => {
  const result = decideDay(input({
    days: [day(0, { free: [window(at(8), 30), window(at(9), 60), window(at(10, 30), 30)], freeMinutes: 200 })],
    tasks: [task("a", at(11), action("a"), { ...action("a", 60, 2, 1), splittable: false })],
    times: { 2: { suits: [window(at(9), 25)], avoid: [] } },
  }));
  expect(result.blocks.map(b => [b.actionId, b.start])).toEqual([["a0", at(8)], ["a1", at(9)]]);
  expect(result.outlooks[0]).toMatchObject({ todayMinutes: 85, shortageMinutes: 0 });
});

it("過ぎた期限は相談に残し、別の締切に使える余力を減らさない", () => {
  const past = task("a", at(7), ...Array.from({ length: 4 }, (_, i) => action("a", 150, 2, i)));
  const next = task("b", at(16, 0, 1), action("b"));
  const plan = input({ days: [day(), day(1)], tasks: [next] });
  const result = decideDay({ ...plan, tasks: [next, past] });
  expect(result.outlooks[0]).toMatchObject({ outlook: "overdue", remedies: ["ask"] });
  expect(result.outlooks[1]).toEqual(decideDay(plan).outlooks[0]);
});

it("5分ずつしか空かない日を分割の続きに数えず、今日だけで無理なら不足を伝える", () => {
  const days = [day(), ...Array.from({ length: 5 }, (_, i) => day(i + 1, {
    free: [8, 10, 12, 14, 16, 18].map(hour => window(at(hour, 0, i + 1), 5)),
  }))];
  const plan = input({ days, tasks: [task("a", at(16, 0, 5), action("a", 75))] });
  expect(decideDay(plan).outlooks[0]).toMatchObject({ todayMinutes: 75, shortageMinutes: 0 });
  expect(decideDay({ ...plan, doneMinutesToday: 275 }).outlooks[0]).toMatchObject({
    todayMinutes: 25, shortageMinutes: 50, outlook: "short",
  });
  const short = decideDay({ ...plan, tasks: [task("b", at(16, 0, 5), action("b", 5, 1))], doneMinutesToday: 300 });
  expect(short.outlooks[0]).toMatchObject({ todayMinutes: 0, shortageMinutes: 0 });
});

it("42日先の開始指定を前倒しせず、作業できる時刻を過ぎたら同じ日でも不足を示す", () => {
  const last = day(42);
  const work = {
    ...task("a", at(18, 0, 42), { ...action("a", 40), splittable: false }),
    notBefore: at(14, 0, 42), workUntil: at(16, 0, 42),
  };
  const plan = input({ days: [day(), last], tasks: [work] });
  expect(decideDay(plan).outlooks[0]).toMatchObject({ todayMinutes: 0, outlook: "ok" });
  const ready = { ...plan, days: [day(42, { capacity: legacyCapacity({ rest: "usual" }) })], date: last.date, now: at(9, 0, 42) };
  expect(decideDay(ready).blocks).toMatchObject([{ start: work.notBefore, end: at(14, 40, 42) }]);
  const late = decideDay({ ...ready, now: at(15, 30, 42) });
  expect(late.blocks).toEqual([]);
  expect(late.outlooks[0]).toMatchObject({ outlook: "short", shortageMinutes: 40 });
});
