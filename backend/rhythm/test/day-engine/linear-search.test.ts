import { deepStrictEqual, ok } from "node:assert/strict";
import { it } from "vitest";
import { estimateCapacity, projectSchedule, tryChange, type Alternative, type EngineInput } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

function example(seed: number) {
  let state = seed;
  const draw = (n: number) => {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  };
  const capacity = estimateCapacity({ version: 1 });
  const days = [
    day(0, { capacity, free: [window(at(9), 80 + draw(110))] }),
    day(1, { capacity, free: [window(at(9, 0, 1), 5 + draw(18)),
      ...Array.from({ length: 8 + draw(12) }, (_, i) => window(at(10, i * 10, 1), 5))] }),
    ...[2, 3, 4].map(i => day(i, { capacity, free: draw(2) ? [window(at(9, 0, i), 5 + draw(100))] : [] })),
  ];
  const step = action("a", 50 + draw(36), draw(2) ? 1 : 3);
  if (!draw(3)) step.demand.emotional = 3;
  return input({ days, tasks: [task("a", at(17, 0, 1), step)] });
}

function linear(engine: EngineInput, room: number) {
  const result: Alternative[] = [];
  for (let minutesToday = 1; minutesToday <= room; minutesToday++) {
    const change = { taskId: "a", kind: "earlier", minutesToday } as const;
    if (!tryChange(engine, change).resolves) continue;
    result.push({ ...change, resolves: true, shortageAfter: 0 });
    break;
  }
  for (let extendDays = 1; extendDays <= 3; extendDays++) {
    const change = { taskId: "a", kind: "deadline", extendDays } as const;
    if (!tryChange(engine, change).resolves) continue;
    result.push({ ...change, resolves: true, shortageAfter: 0 });
    break;
  }
  return result;
}

it.each(Array.from({ length: 20 }, (_, i) => i * 50))("前倒し・延長は1分・1日刻みの試算と一致する（%iから50件）", start => {
  const kinds = new Set<string>();
  for (let i = start; i < start + 50; i++) {
    const engine = example(7919 * i + 17);
    const { decision } = projectSchedule(engine);
    const row = decision.outlooks[0];
    ok(row && !decision.incompleteAlternativeTaskIds);
    const room = Math.min(row.remainingMinutes - row.todayMinutes, decision.limitMinutes - decision.usedMinutes);
    const expected = row.outlook === "short" ? linear(engine, room) : [];
    deepStrictEqual(decision.alternatives, expected, "例 " + String(i));
    for (const item of expected) kinds.add(item.kind);
  }
  deepStrictEqual(kinds, new Set(["earlier", "deadline"]));
});
