import { expect, it } from "vitest";
import type { EngineInput, Placed } from "../../src/index.js";
import { planningDays } from "../../src/day-engine/bands.js";
import { deadlines } from "../../src/day-engine/deadlines.js";
import { action, at, day, input, task, window } from "./fixtures.js";

function estimate(values: Partial<EngineInput>, fixed: Placed[] = []) {
  const plan = input(values);
  return deadlines(plan, planningDays(plan), fixed);
}

it("今夜の必須分に明日の重い作業の上限を織り込み、補正済みの20分を使う", () => {
  const result = estimate({
    now: at(21, 30),
    days: [
      day(0, { free: [window(at(21, 30), 50)], windDown: at(22, 50) }),
      day(1, { free: [window(at(32, 40), 200)] }),
    ],
    tasks: [task("a", at(36), ...Array.from({ length: 6 }, (_, i) => action("a", 20, 3, i)))],
  });
  expect(result[0]).toMatchObject({
    must: 20, target: 75, summary: { remainingMinutes: 120, shortageMinutes: 0, outlook: "tight" },
  });
});

it.each([[80, 35, 0, 274], [100, 60, 21, 278]])("金曜の作業が火曜までの%d分を追い出さない", (minutes, must, shortage, later) => {
  const days = [60, 100, 50, 50, 50].map((length, i) => day(i, { free: [window(at(9, 0, i), length)] }));
  const result = estimate({
    days, tasks: [
      task("b", at(17, 0, 4), action("b", 150), action("b", 150, 2, 1)),
      task("a", at(17, 0, 1), action("a", minutes)),
    ],
  });
  expect(result[0]).toMatchObject({ must, summary: { taskId: "a", shortageMinutes: shortage } });
  expect(result[1]).toMatchObject({ must: 278, summary: { taskId: "b", shortageMinutes: later } });
});

it("明日の空き600分を通常225分、重い作業135分までとし、締切以降の空きは数えない", () => {
  const days = [day(), day(1, { free: [window(at(32), 600)] })];
  expect(estimate({ days, tasks: [task("a", at(42), action("a", 180))] })[0]?.must).toBe(0);
  expect(estimate({ days, tasks: [task("a", at(42), action("a", 180, 3))] })[0]?.must).toBe(90);
  expect(estimate({ days, tasks: [task("a", at(33), action("a", 180))] })[0]?.must).toBe(186);
  expect(estimate({ days, tasks: [{ ...task("a", at(42), action("a", 180)), workUntil: at(33) }] })[0]?.must).toBe(186);
});

it("重い分の余力を使い切っても、軽い分の見通しは全体の上限で計算する", () => {
  const days = [day(), day(1)];
  const result = estimate({
    days, doneMinutesToday: 180, doneHeavyMinutesToday: { cognitive: 180, physical: 180 },
    tasks: [task("a", at(40), action("a", 120, 3)), task("b", at(41), action("b", 100, 1))],
  });
  expect(result[0]).toMatchObject({ must: 15, summary: { shortageMinutes: 15 } });
  expect(result[1]).toMatchObject({ must: 35, summary: { shortageMinutes: 0 } });
});

it.each([
  [10, "stated", "ok", 0], [25, "default", "short", 84], [20, "stated", "short", 46],
] as const)("残り6件でも1件%d分なら見通しは実際の分数で変わる", (minutes, minutesSource, outlook, shortageMinutes) => {
  const result = estimate({
    now: at(21, 30), days: [day(0, { windDown: at(22) }), day(1, { free: [window(at(32), 160)] })],
    tasks: [task("a", at(41), ...Array.from({ length: 6 }, (_, i) => ({ ...action("a", minutes, 1, i), minutesSource })))],
  });
  expect(result[0]?.summary).toMatchObject({ outlook, shortageMinutes, estimated: minutesSource === "default" });
});

it("朝の上限から完了分と合意枠を1回ずつ引き、残りの行動から完了分を引き直さない", () => {
  const today = day(0, { freeMinutes: 200, free: [window(at(11), 80)] });
  const values = {
    now: at(11), doneMinutesToday: 100, days: [today], tasks: [task("a", at(14), action("a", 25))],
  };
  expect(estimate(values)[0]).toMatchObject({ must: 32, summary: { shortageMinutes: 2 } });
  const agreed: Placed = {
    ...window(at(11, 30), 15), actionId: "a0", taskId: "a", title: "a", need: 2,
    part: { index: 1, more: true }, reasons: [{ kind: "agreed" }], agreed: true, starter: false,
  };
  expect(estimate(values, [agreed])[0]).toMatchObject({ must: 17, summary: { shortageMinutes: 2 } });
});

it("見えていない先の空きを不足と断定しない。空きがゼロでも超過を消さない", () => {
  const result = estimate({
    days: [day(0, { free: [] })], horizonComplete: false,
    tasks: [task("b", at(41), action("b")), task("a", at(7, 59), action("a")), task("c", null, action("c"))],
  });
  expect(result.map(d => d.summary.outlook)).toEqual(["overdue", "unknown"]);
  expect(result[1]).toMatchObject({ must: 32, target: 32, summary: { shortageMinutes: 0 } });
});
