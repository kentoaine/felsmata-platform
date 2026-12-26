import { expect, it } from "vitest";
import { decideDay, legacyCapacity, projectSchedule } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";
import { student } from "./student.js";

it("今日やらないと間に合わない分を余力の都合で置けなければ、その場で不足として知らせる", () => {
  const { blocks, outlooks } = decideDay(student(at(15, 20), "very_short"));
  const placed = blocks.filter(b => b.taskId === "A").reduce((sum, b) => sum + (b.end - b.start) / 60_000, 0);
  const row = outlooks.find(o => o.taskId === "A");
  expect(row?.outlook).toBe("short");
  expect(row?.shortageMinutes).toBeGreaterThanOrEqual(30);
  expect(row?.todayMinutes).toBe(placed);
});

it("疲れて約束の時刻に置けないとき、今日の締切の不足を隠さない", () => {
  const work = { ...action("a", 60, 3), splittable: false };
  const { conflicts, outlooks } = decideDay(input({
    now: at(9, 30), tasks: [task("a", at(12), work)], agreed: [{ actionId: "a0", start: at(9, 30), minutes: 60 }],
    days: [day(0, { free: [window(at(9), 180)] })], ease: { tiredAt: at(9, 30) },
  }));
  expect(conflicts).toHaveLength(1);
  expect(outlooks[0]).toMatchObject({ outlook: "short", shortageMinutes: 60 });
});

it.each(["very_short", "unknown"] as const)("今朝が%sでも、これからの夜が未確定なだけで不足を断定しない", rest => {
  const work = { ...action("a", 60, 3), splittable: false };
  const days = [day(0, { capacity: legacyCapacity({ rest }) }), ...Array.from({ length: 7 }, (_, i) => day(i + 1))];
  const { decision, futureDecisions } = projectSchedule(input({ days, tasks: [task("a", at(18, 0, 7), work)] }));
  const { blocks, held, outlooks } = decision;
  expect(held).toEqual(rest === "unknown" ? [] : [{ taskId: "a", actionId: "a0", why: "no_room" }]);
  const offset = rest === "unknown" ? 0 : 1;
  expect([blocks, ...futureDecisions.map(d => d.blocks)].flat()).toMatchObject([
    { actionId: "a0", ...window(at(8, 30, offset), 60) },
  ]);
  expect(outlooks[0]).toMatchObject({ outlook: "ok", shortageMinutes: 0, remedies: [] });
});

it("置けない理由が帯なら、後の予定を動かしても減らない不足に後回しを勧めない", () => {
  const { outlooks } = decideDay(input({
    now: at(15, 20), days: [day(0, { capacity: legacyCapacity({ rest: "very_short" }), free: [window(at(15, 20), 240)] })],
    tasks: [task("a", at(20), { ...action("a", 60, 3), splittable: false }), task("b", null, action("b", 10, 1))],
    agreed: [{ actionId: "b0", start: at(18), minutes: 10 }],
  }));
  expect(outlooks[0]?.shortageMinutes).toBeGreaterThan(0);
  expect(outlooks[0]?.remedies).not.toContain("move");
});

it.each([2, 3] as const)("締切のない負荷%dの作業も、余力に合う時間に1つ出す", need => {
  const { blocks, next } = decideDay(input({ tasks: [task("a", null, action("a", 60, need))] }));
  expect(next.kind).not.toBe("clear");
  expect(blocks).toHaveLength(1);
  expect(blocks[0]).toMatchObject({ actionId: "a0", need, starter: false });
});

it("分けられない40分の作業しか残っていなければ、締切がなくても丸ごと出す", () => {
  const work = { ...action("a", 40, 2), splittable: false };
  const { blocks } = decideDay(input({ tasks: [task("a", null, work), task("b", null, action("b", 10, 1))] }));
  expect(blocks.map(b => [b.actionId, (b.end - b.start) / 60_000])).toEqual([["a0", 40]]);
});

it("余力が足りない時間には、締切のない重い作業を勧めない", () => {
  const { blocks } = decideDay(input({
    now: at(14), days: [day(0, { capacity: legacyCapacity({ rest: "very_short" }) })], tasks: [task("a", null, action("a", 60, 3))],
  }));
  expect(blocks).toEqual([]);
});

it("断った軽い作業の次には、同じ長さでもまだ見せていない軽い作業を出す", () => {
  const { next } = decideDay(input({
    tasks: [task("a", null, action("a", 10, 1)), task("b", null, action("b", 10, 1))],
    declined: [{ actionId: "a0", until: at(9) }], ease: { lighterUntil: at(9) },
  }));
  expect(next).toMatchObject({ kind: "start", block: { actionId: "b0", start: at(8) } });
});
