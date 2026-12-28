import { expect, it } from "vitest";
import { decideDay, estimateCapacity, tryChange, verifyDecision, type PlanChange } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
const days = [day(0, { capacity, free: [window(at(9), 60)] }), day(1, { capacity, free: [] }), day(2, { capacity })];
const work = task("a", at(16), { ...action("a", 60), goalId: "g" });
const engine = input({ days, tasks: [work] });

it("1日延ばしても空きのない日は不足を残し、2日延ばすと解消する。元の入力は変えない", () => {
  const original = structuredClone(engine);
  const once = tryChange(engine, { taskId: "a", kind: "deadline", extendDays: 1 });
  expect(once.violations).toEqual([]);
  expect(once.shortageAfter).toBeGreaterThan(0);
  expect(once.resolves).toBe(false);
  const trial = tryChange(engine, { taskId: "a", kind: "deadline", extendDays: 2 });
  expect(trial).toMatchObject({ violations: [], shortageAfter: 0, resolves: true });
  expect(trial.decision.outlooks[0]?.dueAt).toBe(at(16, 0, 2));
  expect(verifyDecision(trial.input, trial)).toEqual([]);
  expect(trial.decision.alternatives).toEqual([]);
  expect(trial.decision.startBy).toEqual([{ taskId: "a", state: "ahead", day: "2026-12-09" }]);
  expect(trial.decision.startBy).toEqual(decideDay(trial.input).startBy);
  expect(engine).toEqual(original);
});

it("未確認の先、過大な前倒し、チーム未連携、必須行動の取り下げは試算の成功にしない", () => {
  const original = decideDay(engine);
  const changes: PlanChange[] = [
    { taskId: "a", kind: "deadline", extendDays: 3 }, { taskId: "a", kind: "earlier", minutesToday: 45 },
    { taskId: "a", kind: "team" }, { taskId: "a", kind: "scope", dropIds: ["a0"] },
  ];
  for (const change of changes) {
    const result = tryChange(engine, change);
    expect(result.resolves).toBe(false);
    expect(result.violations).toContainEqual({ kind: "invalid_change", date: engine.date, taskId: "a" });
    expect(result.decision.startBy).toEqual(original.startBy);
    expect(result.decision.milestones).toEqual(original.milestones);
  }
  expect(tryChange({ ...engine, calendarChecked: false }, { taskId: "a", kind: "deadline", extendDays: 2 }).resolves).toBe(false);
});

it("今日はやらない選択を、今日の合意枠にも翌日の配分にも反映する", () => {
  const planned = input({
    days, tasks: [{ ...work, dueAt: at(16, 0, 2) }], agreed: [{ actionId: "a0", start: at(9), minutes: 25 }],
  });
  expect(decideDay(planned).blocks[0]?.agreed).toBe(true);
  const revised = tryChange(planned, { kind: "decline", taskId: "a" });
  expect(revised.violations).toEqual([]);
  expect(revised.decision.blocks).toEqual([]);
  expect(revised.futureDecisions[1]?.usedMinutes).toBe(60);
  expect(revised.shortageAfter).toBe(0);
  expect(planned.agreed).toHaveLength(1);
});

it("省略した行動を経由する先行関係は残す。終わらない先行行動の後に置けない分も不足に含める", () => {
  const source = input({
    days, tasks: [task("a", at(16, 0, 2), { ...action("a", 10), after: [] },
      { ...action("a", 15, 1, 1), after: ["a0"], skippable: true },
      { ...action("a", 20, 1, 2), after: ["a1"] })],
    declined: [{ actionId: "a0", until: at(20, 0, 2) }],
  });
  const revised = tryChange(source, { kind: "scope", taskId: "a", dropIds: ["a1"] });
  expect(revised.violations).toEqual([]);
  expect(revised.decision.blocks).toEqual([]);
  expect(revised.futureDecisions.flatMap(d => d.blocks)).toEqual([]);
  expect(revised.shortageAfter).toBe(30);
  expect(revised.resolves).toBe(false);
});

it("締切延長で作業期限の現地時刻も動かす。日付だけの締切は前夜の就寝時刻を使う", () => {
  const source = input({
    days: [days[0] ?? day(), day(1, { capacity, bedtime: at(23, 30, 1) }), day(2, { capacity })],
    tasks: [{ ...work, dueAt: at(23, 59, 1), workUntil: at(23) }],
  });
  const trial = tryChange(source, { kind: "deadline", taskId: "a", extendDays: 1 });
  expect(trial.input.tasks[0]).toMatchObject({ dueAt: at(23, 59, 2), workUntil: at(23, 30, 1) });
  expect(trial.violations).toEqual([]);
});

it("独立の指定と木の順が混じる40行動で、途中を省略しても先行IDを重複させない", () => {
  const actions = Array.from({ length: 40 }, (_, i) => ({
    ...action("a", 10, 1, i), skippable: i > 0 && i < 39, ...(i === 0 ? { after: [] } : {}),
  }));
  const source = input({ days, tasks: [task("a", at(16), ...actions)] });
  const trial = tryChange(source, { kind: "scope", taskId: "a", dropIds: actions.slice(1, -1).map(a => a.id) });
  expect(trial.input.tasks[0]?.actions.map(a => a.after)).toEqual([[], ["a0"]]);
  expect(trial.resolves).toBe(true);
});
