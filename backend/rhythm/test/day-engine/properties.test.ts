import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { it } from "vitest";
import { decideDay, type DayDecision, type Demand, type EngineInput, type Rest } from "../../src/index.js";
import { planningDays } from "../../src/day-engine/bands.js";
import { deadlines } from "../../src/day-engine/deadlines.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

function sample(seed: number) {
  let state = seed;
  function draw(n: number) {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  }
  const demand = (): Demand => draw(3) === 0 ? 1 : draw(2) ? 2 : 3;
  const rests: Rest[] = ["usual", "short", "very_short", "unknown"];
  const now = at(7, draw(16 * 12) * 5);
  const days = Array.from({ length: 1 + draw(14) }, (_, i) => day(i, {
    rest: rests[draw(4)], windDown: at(22, draw(18) * 5, i),
    free: Array.from({ length: 5 }, (_, j) => window(at(8 + 3 * j, draw(4) * 5, i), 5 + draw(29) * 5)),
  }));
  const tasks = Array.from({ length: 1 + draw(8) }, (_, i) => {
    const id = String.fromCharCode(97 + i);
    const dueAt = draw(5) ? at(8, 5 * draw(168), draw(2) ? 0 : draw(days.length)) : null;
    const actions = Array.from({ length: 1 + draw(4) }, (_, order) => {
      const a = action(id, 5 + draw(90), demand(), order);
      a.demand.physical = demand();
      a.demand.emotional = demand();
      a.splittable = draw(4) !== 0;
      if (!draw(5)) a.aiAssist = "prep";
      if (!draw(4)) a.minutesSource = "default";
      return a;
    });
    return { ...task(id, dueAt, ...actions), workUntil: dueAt && !draw(4) ? dueAt - 90 * minute : undefined };
  });
  const agreed = tasks.flatMap(t => {
    const a = t.actions[draw(t.actions.length)];
    return a && !draw(4) ? [{ actionId: a.id, start: at(8, draw(158) * 5), minutes: a.minutes }] : [];
  });
  const doneMinutesToday = draw(20) * 5;
  return input({
    now, days, tasks, agreed, doneMinutesToday, doneHeavyMinutesToday: draw(doneMinutesToday + 1),
    ease: {
      recoveryLow: !draw(5), easeToday: !draw(6),
      tiredAt: !draw(4) ? now - draw(120) * minute : undefined,
      lighterUntil: !draw(6) ? now + 60 * minute : undefined,
    },
    declined: tasks.flatMap(t => draw(6) ? [] : [{ actionId: t.id + "0", until: now + 60 * minute }]),
    times: { 3: { suits: [window(at(11), 90)], avoid: [window(at(17), 90)] } },
    horizonComplete: draw(8) !== 0,
  });
}

function checkBlocks(plan: EngineInput, result: DayDecision) {
  const today = plan.days[0];
  ok(today);
  let used = plan.doneMinutesToday, heavy = plan.doneHeavyMinutesToday, run = 0;
  let urgent = 0, urgentHeavy = 0;
  const completed = new Set<string>();
  const work = new Map<string, number>(), parts = new Map<string, number>();
  for (const [i, b] of result.blocks.entries()) {
    const task = plan.tasks.find(t => t.id === b.taskId);
    const action = task?.actions.find(a => !completed.has(a.id));
    ok(task && action);
    equal(b.actionId, action.id);
    equal(b.need, Math.max(action.demand.cognitive, action.demand.physical));
    ok(today.free.some(w => w.start <= b.start && b.end <= w.end));
    ok(b.start >= today.dayStart && b.end <= today.windDown - 30 * minute);
    ok(b.end <= Math.min(task.dueAt ?? Infinity, task.workUntil ?? Infinity));
    if (b.agreed) ok(b.end > plan.now);
    else ok(b.start >= plan.now);
    ok(!plan.declined.some(d => d.actionId === b.actionId && d.until > b.start));
    if (b.agreed) ok(plan.agreed.some(a => a.actionId === b.actionId && a.start === b.start && b.end === b.start + a.minutes * minute));
    const previous = result.blocks[i - 1];
    ok(!previous || previous.end <= b.start);
    const length = (b.end - b.start) / minute;
    if (!previous || previous.end + 10 * minute <= b.start) run = 0;
    run += length;
    ok(run <= 50 || (!action.splittable && run === action.minutes));
    const total = (work.get(b.actionId) ?? 0) + length;
    const index = (parts.get(b.actionId) ?? 0) + 1;
    equal(b.part.index, index);
    equal(b.part.more, total < action.minutes);
    ok(length > 0 && total <= action.minutes);
    if (b.part.more) ok(action.splittable && length >= 10 && action.minutes - total >= 10);
    else completed.add(b.actionId);
    if (index === 1 && action.splittable && action.demand.emotional === 3) ok(length <= 15);
    work.set(b.actionId, total);
    parts.set(b.actionId, index);
    ok(b.reasons.length <= 2);
    const band = Math.min(...result.bands.filter(s => s.start < b.end && b.start < s.end).map(s => s.band));
    const next = result.blocks[i + 1];
    if (b.starter) ok(length <= 10);
    else if (b.need > band) {
      ok(band > 0 && b.need === band + 1 && length <= 25);
      ok(!next || next.start >= b.end + 10 * minute);
    }
    if (b.need === 3 && (today.rest === "short" || today.rest === "very_short" || band < 3)) {
      const prior = result.blocks.slice(0, i).reverse().find(p => p.need !== 2);
      ok(!prior || prior.need === 1 || b.start >= prior.end + 60 * minute);
    }
    used += length;
    if (b.need === 3) heavy += length;
    if (task.dueAt !== null && task.dueAt <= plan.now + 1440 * minute &&
      b.reasons.some(r => r.kind === "must_today" || r.kind === "over_avoid")) {
      urgent += length;
      if (b.need === 3) urgentHeavy += length;
    }
  }
  equal(result.usedMinutes, used);
  ok(used - urgent <= Math.max(plan.doneMinutesToday, result.limitMinutes));
  ok(heavy - urgentHeavy <= Math.max(plan.doneHeavyMinutesToday, planningDays(plan).today.heavyLimit));
  ok(result.blocks.filter(b => b.starter).length <= 1);
}

it.each(Array.from({ length: 500 }, (_, i) => 0x5eed1234 + i * 7919))("配置の不変条件を守る seed=%i", seed => {
  const plan = sample(seed);
  const original = structuredClone(plan);
  const result = decideDay(plan);
  deepStrictEqual(plan, original);
  deepStrictEqual(result, decideDay(original));
  checkBlocks(plan, result);
  if ("block" in result.next) ok(result.blocks.includes(result.next.block));
  else if (result.next.kind !== "rest") equal(result.blocks.length, 0);
  if (!result.restKnown) ok(result.bands.every(s => s.band < 3));
  for (const t of plan.tasks) {
    if (t.dueAt !== null && t.dueAt <= plan.now + 1440 * minute) ok(result.outlooks.some(o => o.taskId === t.id));
  }
  const later = { ...plan, now: plan.now + 5 * minute };
  const fixed = result.blocks.filter(b => b.agreed);
  const required = (p: EngineInput) => deadlines(p, planningDays(p), fixed).map(d => [d.task.id, d.must]);
  deepStrictEqual(required(later), required(plan));
});
