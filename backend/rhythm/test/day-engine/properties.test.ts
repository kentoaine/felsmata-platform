import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { it } from "vitest";
import {
  decideDay, estimateCapacity, legacyCapacity, projectCapacity, projectSchedule, remainingTasks, verifyDecision,
  type DayDecision, type Demand, type EngineInput, type LegacyCapacityInput,
} from "../../src/index.js";
import { planningDays } from "../../src/day-engine/bands.js";
import { deadlines } from "../../src/day-engine/deadlines.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

function sample(seed: number, modern: boolean) {
  let state = seed;
  function draw(n: number) {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  }
  const demand = (): Demand => draw(3) === 0 ? 1 : draw(2) ? 2 : 3;
  const rests: LegacyCapacityInput["rest"][] = ["usual", "short", "very_short", "unknown"];
  const now = at(7, draw(16 * 12) * 5);
  let rest: LegacyCapacityInput["rest"] = "unknown";
  const days = Array.from({ length: 1 + draw(14) }, (_, i) => {
    const level = rests[draw(4)] ?? "unknown";
    if (i === 0) rest = level;
    return day(i, {
      windDown: at(22, draw(18) * 5, i),
      free: Array.from({ length: 5 }, (_, j) => window(at(8 + 3 * j, draw(4) * 5, i), 5 + draw(29) * 5)),
    });
  });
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
  const heavy = draw(doneMinutesToday + 1);
  const recoveryLow = !draw(5), eased = !draw(6);
  const tiredAt = !draw(4) ? now - draw(120) * minute : undefined;
  const lighterUntil = !draw(6) ? now + 60 * minute : undefined;
  const sleep = { nights: seed % 29, lastNight: seed % 101, debt: seed % 61, regularity: seed % 57 };
  const capacity = modern ? estimateCapacity({
    version: 1, sleep, recovery: { days: seed % 61, hrv: seed % 47, restingHeartRate: seed % 83 }, ease: eased,
  }) : legacyCapacity({ rest, recoveryLow, ease: eased || tiredAt !== undefined });
  return input({
    now, days: days.map((window, i) => ({ ...window, capacity: projectCapacity(capacity, i) })),
    tasks, agreed, doneMinutesToday, doneHeavyMinutesToday: { cognitive: heavy, physical: modern ? doneMinutesToday - heavy : heavy },
    ease: { tiredAt, lighterUntil },
    declined: tasks.flatMap(t => draw(6) ? [] : [{ actionId: t.id + "0", until: now + 60 * minute }]),
    times: { 3: { suits: [window(at(11), 90)], avoid: [window(at(17), 90)] } },
    horizonComplete: draw(8) !== 0,
  });
}

function checkBlocks(plan: EngineInput, result: DayDecision) {
  const today = plan.days[0];
  ok(today);
  let used = plan.doneMinutesToday, run = 0;
  const completed = new Set<string>();
  const work = new Map<string, number>(), parts = new Map<string, number>();
  for (const [i, b] of result.blocks.entries()) {
    const task = plan.tasks.find(t => t.id === b.taskId);
    const action = task?.actions.find(a => !completed.has(a.id));
    ok(task && action);
    equal(b.actionId, action.id);
    equal(b.need, Math.max(action.demand.cognitive, action.demand.physical));
    if (b.agreed) ok(b.end > plan.now);
    else ok(b.start >= plan.now);
    ok(!plan.declined.some(d => d.actionId === b.actionId && d.until > b.start));
    if (b.agreed) ok(plan.agreed.some(a => a.actionId === b.actionId && a.start === b.start && b.end === b.start + a.minutes * minute));
    const previous = result.blocks[i - 1];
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
    if (index === 1 && action.minutes >= 20 && action.splittable && action.demand.emotional === 3) ok(length <= 15);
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
    if (b.need === 3 && (today.capacity.basis.includes("sleep_short") || band < 3)) {
      const prior = result.blocks.slice(0, i).reverse().find(p => p.need !== 2);
      ok(!prior || prior.need === 1 || b.start >= prior.end + 60 * minute);
    }
    used += length;
  }
  equal(result.usedMinutes, used);
  ok(result.blocks.filter(b => b.starter).length <= 1);
}

function check(plan: EngineInput) {
  const original = structuredClone(plan);
  const { decision: result, forecast } = projectSchedule(plan);
  const futureDecisions: DayDecision[] = [];
  let tasks = remainingTasks(plan.tasks, result);
  for (let i = 0; tasks.length && i < plan.days.length - 1; i++) {
    const later = forecast(i, { tasks, agreed: [], times: {} });
    futureDecisions.push(later);
    tasks = remainingTasks(tasks, later);
  }
  deepStrictEqual(verifyDecision(plan, { decision: result, futureDecisions }), []);
  deepStrictEqual(plan, original);
  deepStrictEqual(result, decideDay(original));
  checkBlocks(plan, result);
  if ("block" in result.next) ok(result.blocks.includes(result.next.block));
  else if (result.next.kind !== "rest") equal(result.blocks.length, 0);
  if (!result.restKnown && result.capacity.source === "legacy") ok(result.bands.every(s => s.band < 3));
  for (const t of plan.tasks) {
    if (t.dueAt !== null && t.dueAt <= plan.now + 1440 * minute) ok(result.outlooks.some(o => o.taskId === t.id));
  }
  const later = { ...plan, now: plan.now + 5 * minute };
  const fixed = result.blocks.filter(b => b.agreed);
  const required = (p: EngineInput) => deadlines(p, planningDays(p), fixed).map(d => [d.task.id, d.must]);
  deepStrictEqual(required(later), required(plan));
}

it.each(Array.from({ length: 500 }, (_, i) => 0x5eed1234 + i * 7919))("配置の不変条件を守る seed=%i", seed => {
  check(sample(seed, false));
  check(sample(seed, true));
});

it.each([68, 282, 415, 436, 451])("前倒しで先の日が細切れでも幅だけでは不足を変えない seed=%i", seed => {
  const engine = sample(seed, true);
  const schedule = (uncertainty: number) => {
    const days = engine.days.map(d => ({ ...d, capacity: { ...d.capacity, uncertainty } }));
    const { outlooks } = decideDay({ ...engine, days });
    return outlooks.map(o => [o.taskId, o.outlook, o.shortageMinutes, o.remedies]);
  };
  deepStrictEqual(schedule(0.35), schedule(0));
});
