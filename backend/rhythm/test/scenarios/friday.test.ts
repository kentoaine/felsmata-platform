import { expect, it } from "vitest";
import { projectSchedule, tryChange } from "../../src/index.js";
import { action, at, minute, window } from "../day-engine/fixtures.js";
import { currentWeek, interrupted, morning, original, replay, report, scenarios } from "./friday.js";
import { changedMinutes, metrics, shortageResults, type Allocation } from "./metrics.js";

const block = (actionId: string, start: number, minutes: number) => ({ actionId, ...window(start, minutes) });
const day = (offset: number, ...blocks: Allocation["blocks"]) => ({ date: String(offset), windDown: at(22, 0, offset), blocks });

it("平穏な週は毎朝の余力も木曜の空きも変わらない", () => {
  const calm = scenarios.find(s => s.name === "平穏");
  expect(calm).toBeDefined();
  for (let i = 0; i < 5; i++) {
    const { low, engine } = morning(i, [report], calm);
    expect(low).toBe(false);
    expect(engine.days[0]?.freeMinutes).toBe(420);
    expect(engine.days[0]?.capacity.cognitive).toBe(1);
  }
});

it("複数締切の週に気の重い初回の合意と分割しない行動を実際に置く", () => {
  const mixed = scenarios.find(s => s.name === "複数締切");
  if (!mixed) throw new Error("複数締切の週がありません");
  expect(new Set(mixed.tasks.map(t => t.dueAt)).size).toBe(2);
  const actions = mixed.tasks.flatMap(t => t.actions);
  const reluctant = actions.find(a => a.demand.emotional === 3);
  const whole = actions.find(a => !a.splittable);
  expect(whole).toBeDefined();
  expect(reluctant).toBeDefined();
  const monday = morning(0, mixed.tasks, mixed).engine;
  expect(projectSchedule(monday).decision.alternatives).toContainEqual(expect.objectContaining({
    taskId: reluctant?.taskId, kind: "deadline", resolves: true,
  }));
  const { executed } = currentWeek(mixed);
  const blocks = executed.flatMap(d => d.blocks);
  expect(blocks.filter(b => b.actionId === whole?.id)).toHaveLength(1);
  expect(blocks.find(b => b.actionId === reluctant?.id)).toMatchObject({ agreed: true, start: at(9), end: at(9, 15) });
});

it("各行動の締切に対して未完と最後の24時間を数える", () => {
  const work = [day(1, block("a", at(10, 0, 1), 30), block("b", at(11, 0, 1), 30))];
  const actions = [{ id: "a", minutes: 30, dueAt: at(10, 15, 1) }, { id: "b", minutes: 30, dueAt: at(17, 0, 4) }];
  expect(metrics(work, actions, at(17, 0, 4), 0)).toMatchObject({ unfinished: 15, share: 0.25 });
});

it("不足したタスクは週1回数え、完全に解ける案の有無と部分改善の件数を分ける", () => {
  const row = (taskId: string) => ({ taskId, shortageMinutes: 60, outlook: "short" as const });
  const offer = (shortageAfter: number) => ({ taskId: "a", resolves: shortageAfter === 0, shortageAfter });
  const days = [
    { outlooks: [row("a"), row("b")], alternatives: [offer(0), offer(0), offer(30)] },
    { outlooks: [row("a")], alternatives: [offer(10), offer(60)] },
  ];
  expect(shortageResults(days)).toEqual({ shortTasks: 2, solvedTasks: 1, partialOffers: 2 });
  expect(shortageResults([{ outlooks: [row("b")], alternatives: [] }])).toEqual({
    shortTasks: 1, solvedTasks: 0, partialOffers: 0,
  });
});

it("締切前24時間と就寝準備の30分前にかかる部分だけを分単位で数える", () => {
  const actions = [{ id: "a", minutes: 60 }, { id: "b", minutes: 20 }];
  const work = [day(0, block("a", at(21), 60)), day(1, block("b", at(21, 20, 1), 20))];
  const results = metrics(work, actions, at(21, 40, 1), 31);
  expect(results).toEqual({ daily: [60, 20], onTime: true, unfinished: 0, buffer: 40, heavyOnLowDays: 0,
    peak: 60, share: 0.5, changes: 31, unplacedChanges: 0 });
  expect(metrics(work, actions, at(21, 40, 1) - minute, 0)).toMatchObject({ onTime: false, unfinished: 1 });
  expect(metrics(work.slice(0, 1), actions, at(21, 40, 1), 0).onTime).toBe(false);
});

it("同じ日の時刻変更は数えず、日を動かした分は移動元と移動先で二重に数えない", () => {
  const before = [day(0, block("a", at(9), 60)), day(1, block("b", at(10), 30))];
  const after = [day(0, block("a", at(10), 40)), day(1, block("a", at(11), 20), block("b", at(12), 30))];
  expect(changedMinutes(before, after)).toEqual({ changed: 20, unplaced: 0 });
  expect(changedMinutes(after, before)).toEqual({ changed: 20, unplaced: 0 });
  expect(changedMinutes(before, [])).toEqual({ changed: 90, unplaced: 90 });
  expect(changedMinutes([], before)).toEqual({ changed: 90, unplaced: 90 });
});

it("締切前24時間の割合は未完の作業も分母に含め、就寝前への食い込みをそのまま数える", () => {
  const work = [day(0, block("a", at(21, 30), 20))];
  expect(metrics(work, [{ id: "a", minutes: 100 }], at(22), 0)).toMatchObject({
    onTime: false, unfinished: 80, share: 0.2, buffer: 20,
  });
});

it("低余力日は頭と体の片方でも重ければ数え、両方の作業を二重計上しない", () => {
  const head = action("a", 10, 3), body = action("b", 20, 1), both = action("c", 30, 3);
  body.demand.physical = 3;
  both.demand.physical = 3;
  const actions = [head, body, both, action("d", 40, 2)];
  const work = day(0, ...actions.map((a, i) => block(a.id, at(9 + i), a.minutes)));
  expect(metrics([{ ...work, low: true }], actions, at(22), 0).heavyOnLowDays).toBe(60);
  expect(metrics([{ ...work, low: false }], actions, at(22), 0).heavyOnLowDays).toBe(0);
});

it("木金の負債を旧比較の場合だけ解消し、点数を伏せても評価側は同じ水曜を低余力日とする", () => {
  for (const i of [3, 4]) {
    expect(morning(i, [report]).engine.days[0]?.capacity.cognitive).toBe(0.91);
    expect(morning(i, [report], original).engine.days[0]?.capacity.cognitive).toBe(1);
  }
  const missing = scenarios.find(s => s.noScores);
  expect(morning(2, [report], missing).low).toBe(true);
  expect(morning(2, [report], missing).engine.days[0]?.capacity.cognitive).toBe(1);
  expect(currentWeek(missing).metrics.heavyOnLowDays).toBeGreaterThan(0);
});

it("火曜に60分で切り上げたら、前日の予測を残したまま残作業を水曜の入力に戻す", () => {
  const remaining: number[] = [];
  const { metrics } = replay(projectSchedule, engine => {
    remaining.push(engine.tasks.flatMap(t => t.actions).reduce((sum, a) => sum + a.minutes, 0));
  }, interrupted);
  expect(metrics.daily[1]).toBe(60);
  expect(remaining[2]).toBe((remaining[1] ?? 0) - 60);
  expect(metrics.unplacedChanges).toBeGreaterThan(0);
  expect(metrics.onTime).toBe(true);
});

it("水曜の余力低下と木曜朝に増えた予定に対応し、4工程を順に金曜17時までに完了する", () => {
  const result = currentWeek();
  const expected = report.actions.map(a => a.id);
  const actual = [...new Set(result.executed.flatMap(d => d.blocks.map(b => b.actionId)))];
  expect(actual).toEqual(expected);
  expect(result.metrics).toMatchObject({ onTime: true, buffer: 0 });
  expect(result.metrics.share).toBeLessThan(0.273);
  expect(result.metrics.peak).toBeLessThan(162);
  expect(result.slack).toEqual([2, 2, 1, 0]);
  expect(report.actions.map(a => a.after)).toEqual([[], ["report0"], ["report1"], ["report2"]]);
  expect(result.metrics.daily.reduce((a, b) => a + b)).toBe(510);
  expect(result.metrics.changes).toBeGreaterThan(0);
  const wednesday = morning(2, [report]).engine;
  const thursday = morning(3, [report]).engine;
  expect(wednesday.days[0]?.capacity.basis).toContain("sleep_short");
  expect(wednesday.days[1]?.freeMinutes).toBe(420);
  expect(thursday.days[0]?.freeMinutes).toBe(90);
  expect(result.metrics.daily[3]).toBeLessThanOrEqual(90 * 0.65);
});

it("睡眠がふだんどおりの水曜よりも実際の水曜を軽くする", () => {
  const rested = morning(0, [report]).engine.days;
  const control = replay((engine, rest) => projectSchedule(rest === "usual" ? engine : {
    ...engine, days: engine.days.map((d, i) => ({ ...d, capacity: rested[i]?.capacity ?? d.capacity })),
  }));
  expect(currentWeek().metrics.daily[2]).toBeLessThan(control.metrics.daily[2] ?? 0);
});

it.each(scenarios.slice(1))("$name の週を再計画し、余白を保ったまま、実行した分と代替案の試算を分けて数える", scenario => {
  const { metrics, executed, slack, solvedTasks, shortTasks, partialOffers } = currentWeek(scenario);
  const overloaded = scenario.tasks.length === 2 && scenario.declineOn === 2;
  const required = scenario.tasks.flatMap(t => t.actions).reduce((total, a) => total + a.minutes, 0);
  expect(metrics.buffer).toBe(0);
  expect(metrics.onTime).toBe(!overloaded);
  expect(slack).toHaveLength(scenario.tasks.length === 2 ? 6 : 4);
  expect(slack.every(d => d !== null && d >= 0)).toBe(true);
  if (scenario.declineOn === 2) {
    expect(executed[2]?.blocks).toEqual([]);
    const trial = tryChange(morning(2, [report]).engine, { kind: "decline", taskId: report.id });
    expect(trial.input.declined).toEqual(morning(2, [report], scenario).engine.declined);
  }
  for (let i = 0; i < 5; i++) {
    const today = morning(i, scenario.tasks, scenario).engine.days[0];
    if (scenario.noScores) expect(today?.capacity).toMatchObject({ source: "prior", uncertainty: 0.25 });
    if (scenario.persistentDebt) expect(today?.capacity.basis).toContain("sleep_debt");
  }
  expect(metrics.daily.reduce((sum, m) => sum + m, 0) + metrics.unfinished).toBe(required);
  if (overloaded) {
    expect([solvedTasks, shortTasks, partialOffers]).toEqual([1, 2, 2]);
    expect(metrics.unfinished).toBeGreaterThan(0);
  } else {
    expect(metrics.unfinished).toBe(0);
  }
});
