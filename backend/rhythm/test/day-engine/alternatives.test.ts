import { expect, it } from "vitest";
import { alternatives, decideDay, estimateCapacity, projectSchedule, tryChange, verifyDecision, type EngineInput } from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
const slot = (i: number, minutes: number) => day(i, { capacity, free: minutes ? [window(at(9, 0, i), minutes)] : [] });
const fragments = day(1, { capacity, free: [
  window(at(9, 0, 1), 10), ...Array.from({ length: 16 }, (_, i) => window(at(10, 10 * i, 1), 5)),
] });
const due = at(16);
const tomorrow = at(20, 0, 1);

function offers(engine: EngineInput) {
  const original = structuredClone(engine);
  const plan = projectSchedule(engine);
  expect(verifyDecision(engine, plan)).toEqual([]);
  const result = plan.decision.alternatives;
  expect(alternatives(engine)).toEqual(result);
  expect(decideDay(engine).alternatives).toEqual(result);
  for (const alt of result) {
    const trial = tryChange(engine, alt);
    expect(trial.violations).toEqual([]);
    expect(verifyDecision(trial.input, trial)).toEqual([]);
    expect(trial.shortageAfter).toBe(alt.shortageAfter);
    expect(trial.resolves).toBe(alt.resolves);
  }
  expect(engine).toEqual(original);
  return result;
}

it("明日の細切れの空きで足りなくなる分を今日の上限内で最小限前倒しする", () => {
  const engine = input({ days: [slot(0, 180), fragments], tasks: [task("a", tomorrow, action("a", 80))] });
  expect(offers(engine)).toContainEqual({ kind: "earlier", taskId: "a", minutesToday: 18, resolves: true, shortageAfter: 0 });
  expect(tryChange(engine, { taskId: "a", kind: "earlier", minutesToday: 17 }).resolves).toBe(false);
  const capped = { ...engine, doneMinutesToday: 55 };
  expect(offers(capped).some(a => a.kind === "earlier")).toBe(false);
});

it("分けて実際に2日以上使えるときだけ分割を提案する", () => {
  const taskA = task("a", tomorrow, { ...action("a", 80), splittable: false });
  const engine = input({ days: [slot(0, 100), slot(1, 100)], tasks: [taskA] });
  expect(offers(engine)).toContainEqual({ kind: "split", taskId: "a", resolves: true, shortageAfter: 0 });
  expect(offers({ ...engine, days: [slot(0, 100), slot(1, 0)] }).some(a => a.kind === "split")).toBe(false);
});

it("後のタスクを別の日に動かせて、別の締切の不足を増やさない場合にだけ動かす", () => {
  const early = task("a", due, action("a", 45));
  const later = task("b", tomorrow, action("b", 20, 1));
  const engine = input({
    days: [slot(0, 90), slot(1, 180)], tasks: [early, later],
    agreed: [{ actionId: "b0", start: at(9), minutes: 20 }],
  });
  expect(offers(engine)).toContainEqual({ kind: "move", taskId: "a", resolves: true, shortageAfter: 0 });
  const trial = tryChange(engine, { taskId: "a", kind: "move" });
  expect(trial.futureDecisions[0]?.blocks[0]?.actionId).toBe("b0");
  const full = { ...engine, days: [slot(0, 90), slot(1, 0)] };
  expect(offers(full).some(a => a.kind === "move")).toBe(false);
  expect(offers({ ...engine, calendarChecked: false }).some(a => a.kind === "move")).toBe(false);
});

it("締切のない合意済みの25分を移すとき、明日に13分だけ入っても移動できたとしない", () => {
  const engine = input({
    days: [slot(0, 90), slot(1, 20)], tasks: [task("a", due, action("a", 45)), task("b", null, action("b", 25, 1))],
    agreed: [{ actionId: "b0", start: at(9), minutes: 25 }],
  });
  expect(offers(engine).some(a => a.kind === "move")).toBe(false);
  expect(offers({ ...engine, days: [slot(0, 90), slot(1, 60)] }).some(a => a.kind === "move")).toBe(true);
});

it("省略できる行動から不足を消す最小個数を探し、必要な行動を残す", () => {
  const optional = (order: number, minutes: number) => ({ ...action("a", minutes, 1, order), skippable: true });
  const steps = [action("a", 35), optional(1, 5), optional(2, 25), optional(3, 30)];
  const engine = input({ days: [slot(0, 80)], tasks: [task("a", due, ...steps)] });
  expect(offers(engine)).toContainEqual({ kind: "scope", taskId: "a", dropIds: ["a2", "a3"], resolves: true, shortageAfter: 0 });
  expect(offers({ ...engine, days: [slot(0, 50)] }).some(a => a.kind === "scope")).toBe(false);
});

it("同じ行動を二度外す範囲の変更は受け付けない", () => {
  const optional = { ...action("a", 40, 1, 1), skippable: true };
  const engine = input({ days: [slot(0, 90)], tasks: [task("a", due, action("a", 20, 1), optional)] });
  const trial = tryChange(engine, { kind: "scope", taskId: "a", dropIds: ["a1", "a1"] });
  expect(trial.violations).toEqual([{ date: engine.date, kind: "invalid_change", taskId: "a" }]);
  expect(trial.input.tasks).toEqual(engine.tasks);
});

it("同じ行動と時刻の辞退を繰り返しても一つだけ残し、違う時刻の辞退は保つ", () => {
  const first = { actionId: "a0", until: at(10) };
  const engine = input({
    days: [slot(0, 210), slot(1, 210)], tasks: [task("a", tomorrow, action("a", 25), action("a", 30, 1, 1))],
    declined: [first],
  });
  const change = { kind: "decline" as const, taskId: "a", until: at(11) };
  const once = tryChange(engine, change);
  const twice = tryChange(once.input, change);
  expect(once.input.declined).toEqual([first, { actionId: "a0", until: at(11) }, { actionId: "a1", until: at(11) }]);
  expect(twice.input).toEqual(once.input);
  expect(twice.decision).toEqual(once.decision);
  expect(engine.declined).toEqual([first]);
});

it("行動が40件でも、見積もりと余力から取り下げる必要がない組み合わせを除いて最小の組を探す", () => {
  const steps = Array.from({ length: 40 }, (_, i) => ({ ...action("a", 10, 1, i), skippable: i > 0 }));
  const engine = input({ days: [slot(0, 100)], tasks: [task("a", due, ...steps)] });
  const scope = offers(engine).find(a => a.kind === "scope");
  expect(scope?.dropIds).toHaveLength(35);
  expect(scope?.dropIds).not.toContain("a0");
  const early = input({ days: [day(0, { capacity })], tasks: [task("a", at(8, 50), ...steps)] });
  expect(offers(early).find(a => a.kind === "scope")?.dropIds).toHaveLength(36);
});

it.each([
  { length: 20, away: 2, dropIds: ["a18", "a19"] },
  { length: 16, away: 3, dropIds: ["a13", "a14", "a15"] },
])("全期間が自宅なら$length件の最後にある外出$away件を探索前に外す", ({ length, away, dropIds }) => {
  const steps = Array.from({ length }, (_, i) => ({
    ...action("a", 20, 1, i), skippable: true, after: [], place: i < length - away ? null : "away" as const,
  }));
  const engine = input({
    days: [slot(0, 360), slot(1, 360)], tasks: [task("a", tomorrow, ...steps)],
    places: [{ ...window(at(8), 36 * 60), kind: "home" }],
  });
  const choice = { kind: "scope" as const, taskId: "a", dropIds };
  expect(tryChange(engine, choice)).toMatchObject({ resolves: true, violations: [] });
  const result = projectSchedule(engine).decision;
  expect(result.alternatives).toContainEqual({ ...choice, resolves: true, shortageAfter: 0 });
  expect(result.incompleteAlternativeTaskIds).toBeUndefined();
});

it("場所の情報が途中で切れた日の空きには外出を残せる", () => {
  const engine = input({
    days: [slot(0, 120)], tasks: [task("a", due,
      { ...action("a", 20, 1), place: "away", skippable: true, after: [] },
      { ...action("a", 80, 1, 1), skippable: true, after: [] })],
    places: [{ ...window(at(9), 90), kind: "home" }],
  });
  expect(offers(engine).find(a => a.kind === "scope")?.dropIds).toEqual(["a1"]);
});

it.each(["cognitive", "physical"] as const)("不足が %s の上限なら、先に並んだ軽作業を残し、必要な重い分だけ外す", axis => {
  const steps = Array.from({ length: 22 }, (_, i) => {
    const step = action("a", 10, 1, i);
    if (i > 17) step.demand[axis] = 3;
    return { ...step, skippable: i > 0 };
  });
  const days = [day(0, { capacity: { ...capacity, [axis]: 0.1 } })];
  const engine = input({ days, tasks: [task("a", at(21), ...steps)] });
  const scope = offers(engine).find(a => a.kind === "scope");
  expect(scope?.dropIds).toEqual(["a18", "a19", "a20"]);
});

it("場所の好みと今日の滞在が一致する移動先で、追加の10分を確保し残る不足を示す", () => {
  const today = day(0, { capacity, free: [window(at(9), 180), window(at(17), 60)] });
  const away = window(at(17), 60);
  const engine = input({
    days: [today, fragments], tasks: [task("a", tomorrow, action("a", 90))],
    places: [{ ...window(at(8), 480), kind: "home" }, { ...away, kind: "work" }],
    times: { 2: { avoid: [], suits: [{ ...away, source: "place" }] } },
  });
  const option = { kind: "place", taskId: "a", minutesToday: 10, toPlace: "work", resolves: false, shortageAfter: 10 } as const;
  expect(offers(engine)).toContainEqual(option);
  const trial = tryChange(engine, option);
  expect(trial.decision.blocks.at(-1)).toMatchObject({ start: at(17), end: at(17) + 10 * minute });
  expect(offers({ ...engine, times: {} }).some(a => a.kind === "place")).toBe(false);
  expect(offers({ ...engine, places: [] }).some(a => a.kind === "place")).toBe(false);
});

it("AI準備後も本人の確認時間を確保し、同意なし・本人の見積もりでは短くしない", () => {
  const step = { ...action("a", 60), aiAssist: "prep" as const, minutesSource: "table" as const };
  const engine = input({ days: [slot(0, 70)], tasks: [task("a", due, step)], preparationAllowed: true });
  const prep = { kind: "prep", taskId: "a" } as const;
  expect(offers(engine)).toContainEqual({ ...prep, resolves: true, shortageAfter: 0 });
  expect(tryChange(engine, prep).decision.usedMinutes).toBe(20);
  expect(offers({ ...engine, preparationAllowed: false })).toEqual([]);
  expect(offers({ ...engine, tasks: [task("a", due, { ...step, minutesSource: "stated" })] })).toEqual([]);
});

it("締切は実現できる最少日数だけ延ばし、チームへの相談は連携があるときに限る", () => {
  const work = task("a", due, action("a", 60));
  const engine = input({ days: [slot(0, 60), slot(1, 0), slot(2, 180), slot(3, 180)], tasks: [work] });
  expect(offers(engine)).toEqual([{ kind: "deadline", taskId: "a", extendDays: 2, resolves: true, shortageAfter: 0 }]);
  expect(offers({ ...engine, tasks: [{ ...work, teamLinked: true }] }))
    .toContainEqual({ kind: "team", taskId: "a", resolves: true, shortageAfter: 0 });
  expect(offers({ ...engine, horizonComplete: false })).toEqual([]);
});

it("就寝前しか空いていない日は、余力の上限を守れても解決案に含めない", () => {
  const late = day(1, { capacity, free: [window(at(22, 30, 1), 30)] });
  const engine = input({ days: [slot(0, 0), late], tasks: [task("a", at(23), action("a", 10))] });
  expect(offers(engine)).toEqual([]);
  expect(tryChange(engine, { kind: "deadline", taskId: "a", extendDays: 1 }).resolves).toBe(false);
});
