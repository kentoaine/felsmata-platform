import { deepStrictEqual, ok } from "node:assert/strict";
import { it } from "vitest";
import { estimateCapacity, projectSchedule, tryChange, type Alternative, type EngineInput } from "../../src/index.js";
import { action, at, day, input, seededDraw, task, window } from "./fixtures.js";

function example(seed: number) {
  const draw = seededDraw(seed);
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

function scopeExample(seed: number) {
  const draw = seededDraw(9719 * seed + 17);
  const capacity = estimateCapacity({ version: 1 });
  const today = day(0, { capacity, free: [window(at(9), 75 + 5 * draw(41))] });
  const steps = Array.from({ length: 3 + draw(4) }, (_, i) => {
    const a = action("a", 10 + draw(51), draw(3) ? 2 : 3, i);
    a.skippable = i > 0 && !!draw(5);
    a.splittable = !!draw(3);
    if (i > 0 && !draw(4)) a.place = "work";
    return a;
  });
  const places = [{ ...window(at(8), draw(2) ? 600 : 120), kind: "home" as const }];
  return input({ days: [today], tasks: [task("a", at(16), ...steps)], places });
}

function linearScope(engine: EngineInput) {
  const options = engine.tasks[0]?.actions.filter(a => a.skippable) ?? [];
  const priority = [...options].sort((a, b) => b.minutes - a.minutes);
  let choices: string[][] = [[]];
  for (const step of priority.reverse()) choices = [...choices.map(ids => [step.id, ...ids]), ...choices];
  for (const ids of choices.sort((a, b) => a.length - b.length)) {
    if (!ids.length) continue;
    const dropIds = options.filter(a => ids.includes(a.id)).map(a => a.id);
    if (tryChange(engine, { taskId: "a", kind: "scope", dropIds }).resolves) return dropIds;
  }
}

it.each(Array.from({ length: 10 }, (_, i) => i * 100 + 1))("場所で候補を絞ってもすべての省略の組を試した結果と一致する（%iから100件）", start => {
  let found = 0;
  for (let seed = start; seed < start + 100; seed++) {
    const engine = scopeExample(seed);
    const { decision } = projectSchedule(engine);
    const expected = decision.outlooks[0]?.outlook === "short" ? linearScope(engine) : undefined;
    const chosen = decision.alternatives.find(a => a.kind === "scope");
    deepStrictEqual(chosen?.dropIds, expected, "seed=" + String(seed));
    if (chosen) found++;
  }
  ok(found > 0);
});
