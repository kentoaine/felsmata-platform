import { expect, it } from "vitest";
import { decideDay, legacyCapacity, planDateFor } from "../../src/index.js";
import { action, at, date, day, input, minute, task, timeZone, window } from "./fixtures.js";

it("10時に始めるのは採用済みの10時半締切の作業で、別の作業を再選択しない", () => {
  const a = { ...action("a"), splittable: false }, b = { ...action("b"), splittable: false };
  const result = decideDay(input({
    now: at(10), days: [day(0, { free: [window(at(10), 30), window(at(13), 25), window(at(14), 45)] })],
    tasks: [task("b", at(14), b), task("a", at(10, 30), a)],
  }));
  expect(result.blocks.map(block => [block.actionId, block.start])).toEqual([["a0", at(10)], ["b0", at(13)]]);
  expect(result.next).toEqual({ kind: "start", block: result.blocks[0] });
});

it("朝の200分のうち100分を終えた後も、残り25分を消さない", () => {
  const result = decideDay(input({
    now: at(11), days: [day(0, { freeMinutes: 200, free: [window(at(11), 80)] })],
    tasks: [task("a", at(13), action("a"))], doneMinutesToday: 100,
  }));
  expect(result).toMatchObject({ limitMinutes: 130, usedMinutes: 125, outlooks: [{ todayMinutes: 25 }] });
  expect(result.blocks).toHaveLength(1);
});

it("本人の時刻を先に取り、重なった約束も予定外の約束も勝手に動かさない", () => {
  const result = decideDay(input({
    now: at(8, 5), tasks: ["a", "b", "c", "d"].map(id => task(id, at(11), action(id))),
    agreed: [
      { actionId: "b0", start: at(8), minutes: 25 }, { actionId: "c0", start: at(8, 10), minutes: 25 },
      { actionId: "d0", start: at(12), minutes: 25 },
    ],
  }));
  expect(result.blocks.map(b => [b.actionId, b.start])).toEqual([["b0", at(8)], ["a0", at(8, 25)]]);
  expect(result.next).toMatchObject({ kind: "start", block: { actionId: "b0", agreed: true } });
  expect(result.conflicts).toEqual([{ actionId: "c0", start: at(8, 10) }, { actionId: "d0", start: at(12) }]);
  expect(result.usedMinutes).toBe(50);
});

it("後の行動の合意時刻までに前の行動を終えられるときだけ木の順に置く", () => {
  const tasks = [task("a", at(14), action("a"), action("a", 10, 1, 1))];
  const agreed = [{ actionId: "a1", start: at(9), minutes: 10 }];
  const result = decideDay(input({ tasks, agreed }));
  expect(result.blocks.map(b => b.actionId)).toEqual(["a0", "a1"]);
  expect(result.blocks[1]).toMatchObject({ agreed: true, start: at(9) });
  const late = decideDay(input({ tasks, agreed, now: at(8, 45) }));
  expect(late.conflicts).toEqual([{ actionId: "a1", start: at(9) }]);
  expect(late.blocks.map(b => b.actionId)).toEqual(["a0"]);
});

it("合意の前半を目安に1回だけ数え、続きに同じ行動の番号を付ける", () => {
  const result = decideDay(input({
    tasks: [task("a", at(41), action("a", 80))], days: [day(), day(1)],
    agreed: [{ actionId: "a0", start: at(9), minutes: 20 }],
  }));
  expect(result.blocks.map(b => [b.start, b.end, b.part])).toEqual([
    [at(9), at(9, 20), { index: 1, more: true }], [at(9, 20), at(9, 50), { index: 2, more: true }],
  ]);
  expect(result.usedMinutes).toBe(50);
});

it("今は無理・軽いのに・疲れたで選択が変わり、後の提出を飛び越して出さない", () => {
  const tasks = [task("a", at(14), action("a", 45), action("a", 15, 1, 1)), task("b", null, action("b", 5, 1))];
  const plan = input({ now: at(10), tasks });
  expect(decideDay(plan).next).toMatchObject({ kind: "start", block: { actionId: "a0" } });
  const declined = [{ actionId: "a0", until: at(11) }];
  const other = decideDay({ ...plan, declined });
  expect(other.next).toMatchObject({ kind: "start", block: { actionId: "b0" } });
  expect(other.blocks.find(b => b.actionId === "a0")?.start).toBeGreaterThanOrEqual(at(11));
  const light = decideDay({ ...plan, ease: { lighterUntil: at(11) } });
  expect(light.next).toMatchObject({ kind: "start", block: { actionId: "a0", end: at(10, 10) } });
  const rest = decideDay({ ...plan, now: at(15), ease: { tiredAt: at(15) } });
  expect(rest.next).toEqual({ kind: "rest", until: at(15, 15) });
  expect(rest.blocks.every(b => b.start >= at(15, 15))).toBe(true);
});

it("断った行動を後続の提出や約束が復活させない", () => {
  const result = decideDay(input({
    tasks: [task("a", at(9), action("a"), action("a", 5, 1, 1))],
    declined: [{ actionId: "a0", until: at(9) }], agreed: [{ actionId: "a0", start: at(8), minutes: 25 }],
  }));
  expect(result.blocks).toEqual([]);
  expect(result.held.map(h => h.why)).toEqual(["declined", "waits_previous"]);
  expect(result.conflicts).toEqual([{ actionId: "a0", start: at(8) }]);
});

it("締切なしは入力の古い順で合計25分までとし、締切超過を先頭の見通しに残す", () => {
  const result = decideDay(input({ tasks: [
    task("z", null, action("z", 20, 1)), task("a", null, action("a", 10, 1)),
    task("past", at(7, 59), action("past")), task("b", null, action("b", 5, 2)), task("c", null, action("c", 5, 1)),
  ] }));
  expect(result.outlooks[0]).toMatchObject({ taskId: "past", outlook: "overdue" });
  expect(result.blocks.map(b => b.actionId)).toEqual(["z0", "b0"]);
  expect(result.usedMinutes).toBe(25);
  expect(decideDay(input()).next).toEqual({ kind: "clear" });
});

it.each([at(23, 50), at(24, 5), at(27, 59)])("就寝後の%dは前の計画日のまま作業を置かない", now => {
  const result = decideDay(input({ now, tasks: [task("a", at(41), action("a"))] }));
  expect(planDateFor(new Date(now).toISOString(), timeZone)).toBe(date);
  expect(result.blocks).toEqual([]);
  expect(result.next).toEqual({ kind: "wind_down" });
});

it("4時に新しい計画日に入り、起床前は次の作業時刻を示す", () => {
  const now = at(28), tomorrow = day(1, { capacity: legacyCapacity({ rest: "usual" }) });
  const result = decideDay(input({
    now, date: planDateFor(new Date(now).toISOString(), timeZone),
    days: [tomorrow], tasks: [task("a", at(41), action("a"))],
  }));
  expect(result.next).toEqual({ kind: "wait", block: result.blocks[0] });
  expect(result.blocks[0]?.start).toBe(now + 240 * minute);
});

it.each([2, 3] as const)("21時半に帯0でも翌日締切の負荷%dの先頭を10分だけ置き、既定見積もりの不足を伝える", need => {
  const actions = Array.from({ length: 6 }, (_, i) => ({ ...action("a", 25, need, i), minutesSource: "default" as const }));
  const result = decideDay(input({
    now: at(21, 30), tasks: [task("a", at(41), ...actions)],
    days: [
      day(0, { capacity: legacyCapacity({ rest: "very_short" }), windDown: at(22, 30), free: [window(at(21, 30), 60)] }),
      day(1, { free: [8, 10, 12, 14, 16].map((hour, i) => window(at(hour, 0, 1), i === 4 ? 40 : 20)) }),
    ],
  }));
  expect(result.next).toMatchObject({ kind: "start", block: { actionId: "a0", starter: true, end: at(21, 40) } });
  expect(result.blocks).toHaveLength(1);
  expect(result.outlooks[0]).toMatchObject({ estimated: true, shortageMinutes: 100, outlook: "short" });
});

it.each([false, true])("寝不足の朝の55分に重い作業を連続で入れない。別行動への切り替え=%s", separate => {
  const actions = separate ? [action("a", 25, 3), action("a", 25, 3, 1)] : [action("a", 60, 3)];
  const result = decideDay(input({
    now: at(9, 30), tasks: [task("a", at(10, 30), ...actions)],
    days: [day(0, { capacity: legacyCapacity({ rest: "very_short" }), free: [window(at(9, 30), 55)], freeMinutes: 120 })],
  }));
  expect(result.blocks.map(b => [b.start, b.end])).toEqual([[at(9, 30), at(9, 55)]]);
});

it("分割不可の60分は帯が合う空きに置き、地平線のどこにも入らない場合だけ分解を求める", () => {
  const tasks = [task("a", at(41), { ...action("a", 60), splittable: false })];
  const small = day(0, { free: [window(at(10), 35), window(at(13), 35)] });
  const result = decideDay(input({ tasks }));
  expect(result.blocks).toMatchObject([{ start: at(8), end: at(9) }]);
  expect(decideDay(input({ tasks, days: [small, day(1)] })).held[0]?.why).toBe("no_room");
  expect(decideDay(input({ tasks, days: [small] })).held[0]?.why).toBe("needs_breakdown");
});

it("睡眠の記録がなくても高い帯を使い、24時間より先の締切では今日の上限を守る", () => {
  const tasks = [task("a", at(32, 1), action("a", 60))];
  const plan = input({ tasks, days: [day(0, { capacity: legacyCapacity({ rest: "unknown" }), free: [window(at(8, 30), 60)] })] });
  const result = decideDay(plan);
  expect(result.restKnown).toBe(false);
  expect(result.bands).toContainEqual({ start: at(8, 30), end: at(12, 30), band: 3 });
  expect(result.limitMinutes).toBe(39);
  expect(result.usedMinutes).toBe(39);
  const urgent = decideDay({ ...plan, tasks: [task("a", at(32), action("a", 60))] });
  expect(urgent.usedMinutes).toBeGreaterThan(result.limitMinutes);
  expect(urgent.blocks.every(b => b.reasons.some(r => r.kind === "must_today"))).toBe(true);
});

it("必須の端数で10分未満を足さず、目安に達する最後の25分を切らない", () => {
  const actions = Array.from({ length: 6 }, (_, i) => action("a", 25, 3, i));
  const result = decideDay(input({ tasks: [task("a", at(41), ...actions)], days: [day(), day(1)] }));
  expect(result.blocks.map(b => (b.end - b.start) / minute)).toEqual([25, 25, 25, 25]);
  expect(result.outlooks[0]?.todayMinutes).toBe(100);
});

it("先頭の20分も目安だけでは分割せず、1日の上限が迫るときだけ短くする", () => {
  const plan = input({ tasks: [task("a", at(41), action("a", 20))], days: [day(), day(1)] });
  expect(decideDay(plan).blocks).toMatchObject([{ start: at(8), end: at(8, 20), part: { more: false } }]);
  expect(decideDay({ ...plan, doneMinutesToday: 290 }).blocks).toMatchObject([
    { start: at(8), end: at(8, 10), part: { more: true } },
  ]);
});

it("25分の一歩は最初の15分の空きで分けず、同じ日のまとまった空きで終える", () => {
  const first = day(0, { capacity: legacyCapacity({ rest: "unknown" }), free: [window(at(8, 30), 15), window(at(9), 100)] });
  const days = [first, ...Array.from({ length: 7 }, (_, i) => day(i + 1))];
  const plan = input({ days, tasks: [task("a", at(18, 0, 7), action("a", 25, 3))] });
  expect(decideDay(plan).blocks).toMatchObject([{ start: at(9), end: at(9, 25), part: { more: false } }]);
  const agreed = [{ actionId: "a0", start: at(8, 30), minutes: 15 }];
  expect(decideDay({ ...plan, agreed }).blocks).toMatchObject([
    { start: at(8, 30), end: at(8, 45), agreed: true, part: { more: true } },
  ]);
  const soon = decideDay({ ...plan, tasks: [task("a", at(9, 10), action("a", 25, 3))] });
  expect(soon.blocks[0]).toMatchObject({ start: at(8, 30), end: at(8, 45), part: { more: true } });
});

it("軽めの日に25分で済む一歩を先送りせず、分けずに終えられる帯に置く", () => {
  const days = [day(0, { capacity: legacyCapacity({ rest: "unknown", ease: true }) }), ...Array.from({ length: 7 }, (_, i) => day(i + 1))];
  const result = decideDay(input({
    now: at(9), days, tasks: [task("a", at(18, 0, 7), action("a", 25, 3))],
  }));
  expect(result.blocks).toMatchObject([{ start: at(9), end: at(9, 25), part: { more: false } }]);
  expect(result.restKnown).toBe(false);
});

it("軽いのにと答えた時間内に同じ行動の10分片を並べて戻さない", () => {
  const plan = input({ now: at(10), tasks: [task("a", at(14), action("a", 60))], ease: { lighterUntil: at(11) } });
  const result = decideDay(plan);
  expect(result.blocks.filter(b => b.start < at(11))).toMatchObject([{ start: at(10), end: at(10, 10) }]);
  expect(result.blocks[1]?.start).toBe(at(11));
});

it("避けたい時間の直前に残る15分は任意の作業に使える", () => {
  const result = decideDay(input({
    days: [day(0, { free: [window(at(9), 90)] })], tasks: [task("a", null, action("a", 25, 1))],
    times: { 1: { suits: [], avoid: [window(at(9, 15), 75)] } },
  }));
  expect(result.blocks).toMatchObject([{ start: at(9), end: at(9, 15), part: { more: true } }]);
});

it("開始から5分を過ぎた約束も、終了までは別の作業に明け渡さない", () => {
  const result = decideDay(input({
    now: at(10), agreed: [{ actionId: "a0", start: at(9, 50), minutes: 25 }],
    tasks: [task("a", at(14), action("a")), task("b", at(11), action("b"))],
  }));
  expect(result.conflicts).toEqual([]);
  expect(result.blocks).toMatchObject([
    { actionId: "a0", agreed: true, start: at(9, 50), end: at(10, 15) },
    { actionId: "b0", start: at(10, 15) },
  ]);
});

it("好みの時間に先頭を置くと同じ締切の後続が入らない場合は、その時間を後続に残す", () => {
  const result = decideDay(input({
    now: at(10), tasks: [task("a", at(11), action("a"), action("a", 25, 2, 1))],
    times: { 2: { suits: [window(at(10, 35), 25)], avoid: [] } },
  }));
  expect(result.blocks.map(b => [b.actionId, b.start])).toEqual([["a0", at(10)], ["a1", at(10, 35)]]);
  expect(result.next).toMatchObject({ kind: "start", block: { actionId: "a0" } });
});

it("締切までの85分に25分を3件置くとき、好みの時刻より途中の10分休憩を優先する", () => {
  const actions = Array.from({ length: 3 }, (_, i) => ({ ...action("a", 25, 2, i), splittable: false }));
  const result = decideDay(input({
    now: at(9), tasks: [task("a", at(10, 25), ...actions)],
    times: { 2: { suits: [window(at(9, 10), 25)], avoid: [] } },
  }));
  expect(result.blocks.map(b => [b.actionId, b.start, b.end])).toEqual([
    ["a0", at(9), at(9, 25)], ["a1", at(9, 25), at(9, 50)], ["a2", at(10), at(10, 25)],
  ]);
  expect(result.outlooks[0]?.todayMinutes).toBe(75);
});

it("必須35分と目安までの15分が連続し、50分を通してできるなら一片として出す", () => {
  const result = decideDay(input({
    now: at(10), days: [day(), day(1, { free: [window(at(33), 100)] })],
    tasks: [task("a", at(41), action("a", 80))],
  }));
  expect(result.blocks).toMatchObject([{ start: at(10), end: at(10, 50), part: { index: 1, more: true } }]);
  expect(result.usedMinutes).toBe(50);
});
