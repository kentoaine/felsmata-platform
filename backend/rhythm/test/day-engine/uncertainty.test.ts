import { deepStrictEqual } from "node:assert/strict";
import { expect, it } from "vitest";
import { compareAnswers, estimateCapacity, projectCapacity, projectSchedule } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

function contest(seed: number) {
  let state = seed;
  function draw(n: number) {
    state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
    return Math.floor(state / 2 ** 32 * n);
  }
  return {
    first: 60 + 5 * draw(12), second: 70 + 5 * draw(22),
    today: 100 + 5 * draw(25), morning: 95 + 5 * draw(28), evening: 175 + 5 * draw(25),
  };
}

function schedule({ first, second, today, morning, evening }: ReturnType<typeof contest>, uncertainty: number) {
  const capacity = { ...estimateCapacity({ version: 1 }), uncertainty };
  const plan = input({
    days: [day(0, { capacity, free: [window(at(9), today)] }),
      day(1, { capacity: projectCapacity(capacity, 1), free: [window(at(9, 0, 1), morning), window(at(16, 0, 1), evening)] }),
      day(2, { capacity: projectCapacity(capacity, 2) })],
    tasks: [task("b", at(15, 0, 1), { ...action("b", first), splittable: false }),
      task("a", at(21, 0, 1), action("a", second, 3))],
  });
  const { decision } = projectSchedule(plan);
  const questions = decision.alternatives.flatMap(a => {
    if (a.kind !== "deadline") return [];
    const tasks = plan.tasks.map(t => t.id === a.taskId && t.dueAt !== null
      ? { ...t, dueAt: t.dueAt + a.extendDays * 1440 * minute } : t);
    return [{ id: a.taskId, answers: [{ id: "extend", input: { ...plan, tasks } }, { id: "keep", input: plan }] }];
  });
  const { ranked, card, contact } = compareAnswers(plan, questions);
  const warnings = decision.outlooks.map(({ taskId, outlook, shortageMinutes, remedies }) => ({ taskId, outlook, shortageMinutes, remedies }));
  const scores = ranked.map(q => [q.id, q.score, q.answers.map(answer => [answer.id, answer.score])]);
  const placement = decision.blocks.map(b => [b.actionId, b.start, b.end]);
  return { placement, advice: { warnings, alternatives: decision.alternatives, scores, card: card?.id, contact: contact?.id } };
}

it("分けられない90分のうち必須が15分でも、後の重い作業の前倒しで警告を増やさない", () => {
  const sample = { first: 90, second: 120, today: 160, morning: 150, evening: 270 };
  for (const width of [0.06, 0.25]) {
    const { advice, placement } = schedule(sample, width);
    expect(placement[0]?.[0]).toBe("b0");
    expect(advice.warnings).toEqual(["b", "a"].map(taskId => ({ taskId, outlook: "ok", shortageMinutes: 0, remedies: [] })));
    expect(advice.card).toBeUndefined();
  }
});

it("2件とも不足する週で、延長後の前倒しだけで質問の順位を変えない", () => {
  const usual = schedule(contest(148), 0.06).advice;
  expect(usual.warnings.map(o => o.shortageMinutes)).toEqual([19, 12]);
  expect(usual.scores).toHaveLength(2);
  expect(usual.card).toBeDefined();
  expect(schedule(contest(148), 0.25).advice).toEqual(usual);
});

it.each(Array.from({ length: 10 }, (_, i) => i * 100))("推定幅で前倒しは動いても、警告・代替案・質問は同じ（seed=%iから100例）", from => {
  let asked = 0, moved = 0;
  for (let seed = from; seed < from + 100; seed++) {
    const sample = contest(seed);
    const usual = schedule(sample, 0.06), missing = schedule(sample, 0.25);
    deepStrictEqual(usual.advice, missing.advice, "seed=" + String(seed));
    if (usual.advice.card) asked++;
    if (JSON.stringify(usual.placement) !== JSON.stringify(missing.placement)) moved++;
  }
  expect(asked).toBeGreaterThan(0);
  expect(moved).toBeGreaterThan(0);
});
