import { expect, it } from "vitest";
import { decideDay, estimateCapacity, legacyCapacity, projectCapacity, projectSchedule, verifyDecision } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

const early = task("a", at(10, 25), action("a"));
const continuous = (id: string, minutes: number, due: number) =>
  task(id, due, { ...action(id, minutes), splittable: false });
const later = continuous("b", 25, at(10, 55));
const small = [window(at(9), 15), window(at(9, 30), 10)];
const shared = window(at(10), 25);

const calendars = [estimateCapacity({ version: 1 }), legacyCapacity({ rest: "usual" })].map(capacity => ({
  source: capacity.source,
  days: [480, 120].map((length, i) => day(i, {
    capacity: projectCapacity(capacity, i), free: [window(at(9, 0, i), length)],
  })),
}));

it.each(calendars)(
  "$source で今日20時の5分を足しても、朝の不足を明日締切の200分に重ねない", ({ days }) => {
    const a = task("A", at(10), action("A", 120, 1));
    const c = task("C", at(17, 0, 1), action("C", 200, 1));
    const z = task("Z", at(20), action("Z", 5, 1));
    for (const tasks of [[a, c], [a, z, c]]) {
      const plan = input({ now: at(9), days, tasks });
      const result = projectSchedule(plan);
      const placed = [result.decision, ...result.futureDecisions].flatMap(d => d.blocks).filter(b => b.taskId === c.id);
      expect(placed.reduce((sum, b) => sum + (b.end - b.start) / minute, 0)).toBe(200);
      expect(result.decision.outlooks[0]).toMatchObject({ taskId: a.id, shortageMinutes: 90 });
      expect(result.decision.outlooks.at(-1)).toMatchObject({ taskId: c.id, outlook: "tight", shortageMinutes: 0 });
      expect(verifyDecision(plan, result)).toEqual([]);
    }
  },
);

it.each(calendars)(
  "$source で依存先のない60分を挟んでも、明日締切の260分には新たな不足7分だけを数える", ({ days }) => {
    const a = task("A", at(10), action("A", 120, 1));
    const z = task("Z", at(20), { ...action("Z", 60, 1), after: ["missing"] });
    const c = task("C", at(17, 0, 1), action("C", 260, 1));
    const plan = input({ now: at(9), days, tasks: [a, z, c] });
    const result = projectSchedule(plan);
    expect(result.decision.outlooks.map(o => [o.taskId, o.shortageMinutes])).toEqual([["A", 90], ["Z", 60], ["C", 7]]);
    expect(verifyDecision(plan, result)).toEqual([]);
  },
);

it("後の締切に必要な唯一の25分を残し、先の25分を15分と10分で終える", () => {
  const free = [...small, shared, window(at(10, 40), 15)];
  const plan = input({ now: at(9), days: [day(0, { free, freeMinutes: 150 })], tasks: [early, later] });
  const result = decideDay(plan);
  expect(result.blocks).toMatchObject([
    { ...small[0], taskId: "a", part: { index: 1, more: true } },
    { ...small[1], taskId: "a", part: { index: 2, more: false } },
    { ...shared, taskId: "b", part: { index: 1, more: false } },
  ]);
  expect(result.outlooks.map(o => [o.taskId, o.todayMinutes, o.shortageMinutes])).toEqual([["a", 25, 0], ["b", 25, 0]]);
  expect(result.held).toEqual([]);
  expect(result.next).toEqual({ kind: "start", block: result.blocks[0] });
  expect(projectSchedule({ ...plan, tasks: [later, early] }).decision).toEqual(result);
  const tight = decideDay({ ...plan, days: [day(0, { free, freeMinutes: 90 })] });
  expect(tight.outlooks.map(o => [o.todayMinutes, o.shortageMinutes])).toEqual([[25, 0], [25, 4]]);
});

it.each([25, 30, 35, 45, 50, 60, 75, 90])("連続%d分の枠がどの位置にあっても、20〜25分の先の作業と両立する", length => {
  for (let minutes = 20; minutes <= 25; minutes++) {
    const tasks = [task("a", at(14, 30), action("a", minutes)), continuous("b", length, at(17))];
    for (let first = 10; first <= minutes - 10; first++) {
      for (const index of [0, 1, 2]) {
        const sizes = [first, minutes - first];
        sizes.splice(index, 0, length);
        const slots = sizes.map((size, i) => window(at(9 + 2 * i), size));
        const free = [...slots, window(at(15), 15), window(at(15, 30), 15), window(at(16), 15)];
        const result = decideDay(input({ now: at(9), days: [day(0, { free, freeMinutes: 300 })], tasks }));
        expect(result.blocks).toMatchObject(slots.map((slot, i) => ({ ...slot, taskId: i === index ? "b" : "a" })));
        expect(result.outlooks.map(o => o.shortageMinutes)).toEqual([0, 0]);
      }
    }
  }
});

it("長さの違う連続枠を2件とも確保し、作業できる時刻を守る", () => {
  const free = [...small, shared, window(at(10, 40), 35), window(at(11, 25), 25), window(at(12), 40)];
  const tasks = [
    { ...continuous("c", 35, at(14)), workUntil: at(11, 50), notBefore: at(10, 40) },
    early, continuous("b", 25, at(11, 10)),
  ];
  const result = decideDay(input({ now: at(9), days: [day(0, { free, freeMinutes: 200 })], tasks }));
  expect(result.blocks.map(b => [b.taskId, b.start, b.end])).toEqual([
    ["a", at(9), at(9, 15)], ["a", at(9, 30), at(9, 40)], ["b", at(10), at(10, 25)], ["c", at(10, 40), at(11, 15)],
  ]);
  expect(result.outlooks.every(o => o.shortageMinutes === 0)).toBe(true);
});

it("長い先行作業を含むタスクでも、分割できる後続だけを別の締切に合わせて動かせる", () => {
  const free = [window(at(8), 40), ...small, shared, window(at(10, 40), 15), window(at(11, 5), 15)];
  const tasks = [
    task("a", at(10, 25), { ...action("a", 40), splittable: false }, action("a", 25, 2, 1)),
    { ...continuous("b", 25, at(11, 20)), notBefore: at(9) },
  ];
  const result = decideDay(input({ days: [day(0, { free, freeMinutes: 300 })], tasks }));
  expect(result.blocks.map(b => [b.actionId, b.start])).toEqual([
    ["a0", at(8)], ["a1", at(9)], ["a1", at(9, 30)], ["b0", at(10)],
  ]);
  expect(result.outlooks.map(o => o.shortageMinutes)).toEqual([0, 0]);
});

it("どちらも一度で終えられるなら、手前の短い空きで分けない", () => {
  const free = [...small, shared, window(at(10, 30), 25)];
  const result = decideDay(input({ now: at(9), days: [day(0, { free, freeMinutes: 150 })], tasks: [early, later] }));
  expect(result.blocks).toMatchObject([{ ...shared, taskId: "a" }, { ...free[3], taskId: "b" }]);
});

it("開始指定・辞退・場所で使える枠が限られたら、希望時刻と重なる作業を丸ごと移す", () => {
  const free = [window(at(9), 25), shared, window(at(10, 40), 15)];
  const plan = input({
    now: at(9), days: [day(0, { free, freeMinutes: 150 })], tasks: [early, { ...later, notBefore: at(10) }],
    times: { 2: { suits: [shared], avoid: [] } },
  });
  const fixedLength = continuous("a", 25, at(10, 25));
  const home = task("b", at(10, 55), { ...action("b"), place: "home", splittable: false });
  for (const result of [
    decideDay(plan),
    decideDay({ ...plan, tasks: [fixedLength, later], declined: [{ actionId: "b0", until: at(10) }] }),
    decideDay({ ...plan, tasks: [fixedLength, home], places: [{ ...window(at(9), 50), kind: "work" }] }),
  ]) {
    expect(result.blocks).toMatchObject([{ ...free[0], taskId: "a" }, { ...shared, taskId: "b" }]);
  }
});

it("入れ替えると先の締切に間に合わないなら、合意枠と先の作業を守る", () => {
  const free = [...small, shared, window(at(10, 40), 15)];
  const result = decideDay(input({
    now: at(9), days: [day(0, { free, freeMinutes: 150 })], tasks: [early, later, task("c", null, action("c", 15))],
    agreed: [{ actionId: "c0", start: at(9), minutes: 15 }],
  }));
  expect(result.blocks).toMatchObject([{ ...small[0], taskId: "c", agreed: true }, { ...shared, taskId: "a" }]);
  expect(result.outlooks.map(o => o.shortageMinutes)).toEqual([0, 25]);
});

const tomorrow = at(9, 25, 1);
const limited = input({
  now: at(15), days: [day(0, { capacity: legacyCapacity({ rest: "very_short" }) }), day(1, { free: [window(at(9, 0, 1), 25)] })],
  tasks: [task("a", tomorrow, action("a"))], doneMinutesToday: 174,
});

it("24時間以内でも、必須15分を25分に切り上げるために本人の上限を超えない", () => {
  const { decision, forecast } = projectSchedule(limited);
  expect(decision).toMatchObject({ limitMinutes: 189, usedMinutes: 189, outlooks: [{ todayMinutes: 15, shortageMinutes: 0 }] });
  expect(decision.blocks).toMatchObject([{ start: at(15), end: at(15, 15), part: { more: true } }]);
  const next = forecast(0, { tasks: [task("a", tomorrow, action("a", 10))], agreed: [], times: {} });
  expect(next.blocks).toMatchObject([{ start: at(9, 0, 1), end: at(9, 10, 1), part: { more: false } }]);
  const room = decideDay({ ...limited, doneMinutesToday: 164 });
  expect(room.blocks).toMatchObject([{ start: at(15), end: at(15, 25), part: { more: false } }]);
});

it("先の必須15分を切り上げる前に、次の締切の必須10分も上限に含める", () => {
  const result = decideDay({
    ...limited, doneMinutesToday: 164, tasks: [...limited.tasks, task("b", tomorrow + 5 * minute, action("b", 10, 1))],
  });
  expect(result.outlooks.map(o => o.todayMinutes)).toEqual([15, 10]);
  expect(result.usedMinutes).toBe(result.limitMinutes);
});

it.each([45, 50, 55, 60])("明朝に締切が3件続く日は、残り%d分で終えられる分だけまとめる", room => {
  const tasks = ["a", "b", "c"].map((id, i) => task(id, tomorrow + 25 * i * minute, action(id, 25, 1)));
  const result = decideDay({
    ...limited, tasks, doneMinutesToday: 189 - room,
    days: [day(0, { capacity: legacyCapacity({ rest: "very_short" }) }), day(1, { free: [window(at(9, 0, 1), 75)] })],
  });
  expect(result.outlooks.map(o => o.todayMinutes)).toEqual([room >= 55 ? 25 : 15, 15, 15]);
  expect(result.usedMinutes).toBeLessThanOrEqual(result.limitMinutes);
});

it("今日置けない後続の分を差し引いて、余力に収まる一歩を分けない", () => {
  const work = task("b", tomorrow + 5 * minute, action("b", 10, 1));
  const tomorrowOnly = at(9, 0, 1);
  const plan = { ...limited, doneMinutesToday: 164, tasks: [...limited.tasks, work] };
  for (const result of [
    decideDay({ ...plan, tasks: [...limited.tasks, { ...work, notBefore: tomorrowOnly }] }),
    decideDay({ ...plan, declined: [{ actionId: "b0", until: tomorrowOnly }] }),
  ]) {
    expect(result.blocks).toMatchObject([{ taskId: "a", start: at(15), end: at(15, 25), part: { more: false } }]);
  }
});

it("全体に余力が残っていても、重い作業の上限を切り上げで超えない", () => {
  const result = decideDay({
    ...limited, doneMinutesToday: 120, doneHeavyMinutesToday: { cognitive: 120, physical: 120 },
    days: [day(0, { capacity: legacyCapacity({ rest: "unknown" }) }), day(1, { free: [window(at(9, 0, 1), 25)] })],
    tasks: [task("a", tomorrow, action("a", 25, 3))],
  });
  expect(result.usedMinutes).toBe(135);
  expect(result.outlooks[0]?.todayMinutes).toBe(15);
  expect(result.restKnown).toBe(false);
});
