import { expect, it } from "vitest";
import { compareAnswers, decideDay, estimateCapacity, projectCapacity, tryChange, type EngineInput } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

function evening(delay = 0): EngineInput {
  return input({
    now: at(12, 30), days: [day(0, {
      free: [window(at(8), 180), window(at(12, 30), 30), window(at(18, delay), 150 - delay)],
    })],
    tasks: [task("a", at(21), action("a"), action("a", 25, 2, 1), action("a", 25, 2, 2))],
  });
}

it("1問を選ぶ試算では着手日を出さず、同点の進捗確認も優先度の高い予定も全件の比較と同じ結果にする", () => {
  const plan = evening();
  const progress = (id: string, dueAt: number, allowed = true) => ({
    id, dueAt, progress: "b" as const,
    answers: [{ id: "done", input: { ...plan, tasks: [] }, applicable: () => allowed }, { id: "keep", input: plan }],
  });
  const checks = [progress("z", at(19)), progress("a", at(19)), progress("early", at(17), false), progress("later", at(20))];
  const event = (delay: number) => ({ id: "event", answers: [{ id: "yes", input: evening(delay) }] });
  for (const questions of [checks, [...checks, event(10)], [...checks, event(60)]]) {
    const full = compareAnswers(plan, questions);
    const trial = compareAnswers(plan, questions, "trial");
    expect(trial.card?.id).toBe(full.card?.id);
    expect(trial.card?.score).toBe(full.card?.score);
    expect(trial.contact?.id).toBe(full.contact?.id);
    expect(trial.card?.answers.map(a => a.id)).toEqual(full.card?.answers.map(a => a.id));
    expect(trial.card?.answers.every(a => !a.decision.startBy.length)).toBe(true);
  }
  expect(compareAnswers(plan, checks, "trial").card?.id).toBe("a");
  expect(compareAnswers(plan, [...checks, event(60)], "trial").contact?.id).toBe("event");
  expect(decideDay(plan).startBy[0]?.state).toBe("today");
});

it("前倒しで下準備の行動が今日に入っても、推定の幅だけでは質問を出さない", () => {
  for (const uncertainty of [0.06, 0.25]) {
    const capacity = { ...estimateCapacity({ version: 1 }), uncertainty };
    const engine = input({
      now: at(9), preparationAllowed: true,
      days: [0, 1, 2, 3].map(i => day(i, {
        capacity: projectCapacity(capacity, i), free: [window(at(9, 0, i), i === 0 ? 450 : 370)],
      })),
      tasks: [task("a", at(17, 0, 3), action("a", 235, 1),
        { ...action("a", 120, 2, 1), aiAssist: "prep", minutesSource: "table" }, action("a", 465, 1, 2))],
    });
    const trial = tryChange(engine, { taskId: "a", kind: "prep" });
    expect(trial.violations).toEqual([]);
    expect(trial.decision.blocks.some(b => b.actionId === "a1")).toBe(uncertainty === 0.25);
    const result = compareAnswers(engine, [{
      id: "shortage-a", answers: [{ id: "prep", input: trial.input, applicable: d => d.blocks.some(b => b.actionId === "a1") }],
    }]);
    expect(result).toEqual({ ranked: [], card: null, contact: null });
  }
});

it("予定が18時の作業と重なり2片が1時間動けば、今の一手も見通しも同じでも4点になる", () => {
  const plan = evening();
  const result = compareAnswers(plan, [{
    id: "evening", answers: [{ id: "free", input: plan }, { id: "out", input: evening(60) }],
  }]);
  expect(result.ranked).toHaveLength(1);
  expect(result.card).toMatchObject({ id: "evening", score: 4 });
  expect(result.contact).toEqual(result.card);
  expect(result.card?.answers.map(a => a.score)).toEqual([0, 4]);
  expect(result.card?.answers[0]?.decision).toEqual(decideDay(plan));
  expect(result.card?.answers[1]?.decision.blocks.map(b => b.start)).toEqual([at(12, 30), at(19), at(19, 25)]);
});

it("移動が10分でも予定が重なれば画面で確認し、3点未満なら通知・通話に回さない", () => {
  const result = compareAnswers(evening(), [{ id: "out", answers: [{ id: "yes", input: evening(10) }] }]);
  expect(result.card).toMatchObject({ id: "out", score: 2 });
  expect(result.contact).toBeNull();
});

it("答えても計画が変わらない質問と選択肢のない質問は残さない", () => {
  const plan = evening();
  const unchanged = { ...plan, days: [day(0, { free: [
    window(at(8), 180), window(at(12, 30), 30), window(at(18), 70), window(at(19, 30), 60),
  ] })] };
  expect(compareAnswers(plan, [
    { id: "empty", answers: [] }, { id: "later", answers: [{ id: "yes", input: unchanged }] },
  ])).toEqual({ ranked: [], card: null, contact: null });
});

it("種類と見通しの変化は各3点。同点なら締切順とID順で1問だけを選ぶ", () => {
  const plan = input({ tasks: [task("a", at(11), action("a", 25, 1))], days: [day(0, { free: [window(at(8), 120)] })] });
  const tired = { ...plan, ease: { tiredAt: at(8) } };
  const more = { ...plan, tasks: [task("a", at(11), action("a", 100, 1))] };
  const result = compareAnswers(plan, [
    { id: "c", answers: [{ id: "tired", input: tired }] },
    { id: "b", dueAt: at(11), answers: [{ id: "more", input: more }] },
    { id: "a", dueAt: at(11), answers: [{ id: "more", input: more }] },
    { id: "d", dueAt: at(12), answers: [{ id: "tired", input: tired }] },
  ]);
  expect(result.ranked.map(q => [q.id, q.score])).toEqual([["a", 3], ["b", 3], ["d", 3], ["c", 3]]);
  expect(result.card?.id).toBe("a");
  expect(result.contact?.id).toBe("a");
});

it("同点の質問IDは言語設定によらない文字コード順で決める", () => {
  const plan = input({ tasks: [task("a", at(11), action("a", 25, 1))] });
  const tired = { ...plan, ease: { tiredAt: at(8) } };
  const questions = ["a", "A", "z", "ä", "a_1", "a-1"].map(id => ({ id, answers: [{ id: "rest", input: tired }] }));
  expect(compareAnswers(plan, questions).ranked.map(q => q.id)).toEqual(["A", "a", "a-1", "a_1", "z", "ä"]);
});

it("種類が同じでも今の行動が変わる答えを拾い、複数回答の最大を採る", () => {
  const plan = input({ tasks: [task("a", at(13), action("a")), task("b", at(14), action("b"))] });
  const later = { ...plan, declined: [{ actionId: "a0", until: at(9) }] };
  const result = compareAnswers(plan, [{ id: "task", answers: [
    { id: "yes", input: plan }, { id: "no", input: later }, { id: "again", input: later },
  ] }]);
  expect(result.contact).toMatchObject({ score: 4, answers: [{ score: 0 }, { score: 4 }, { score: 4 }] });
  expect(result.contact?.answers[1]?.decision.next).toMatchObject({ kind: "start", block: { actionId: "b0" } });
});

it("30分ちょうどの移動を行動と一片の番号で数え、移動は合計3点までにする", () => {
  const plan = input({ tasks: [task("a", at(19), action("a", 180))], days: [day(0, { free: [window(at(9), 480)] })] });
  const later = { ...plan, days: [day(0, { free: [window(at(9, 30), 450)] })] };
  const result = compareAnswers(plan, [{ id: "later", answers: [{ id: "yes", input: later }] }]);
  expect(result.contact?.score).toBe(5);
  expect(result.contact?.answers[0]?.decision.blocks).toHaveLength(4);
});

it("合いそうな時間で1片だけ30分動くなら得点を残し、質問は表示しない", () => {
  const plan = input({ tasks: [task("a", at(12), action("a"))], days: [day(0, { free: [window(at(9), 180)] })] });
  const later = { ...plan, times: { 2: { suits: [window(at(9, 30), 25)], avoid: [] } } };
  const result = compareAnswers(plan, [{ id: "time", answers: [{ id: "yes", input: later }] }]);
  expect(result.ranked[0]?.score).toBe(1);
  expect(result.card).toBeNull();
  expect(result.contact).toBeNull();
});

it("19時の予定、就寝の変更、2時間の見積もりは回答案だけに反映し、回答後と同じ計画を返す", () => {
  const plan = input({
    now: at(18, 55), days: [day(0, { free: [window(at(19), 240)] })],
    tasks: [task("a", at(23, 30), action("a"))],
  });
  const before = decideDay(plan);
  const confirmed = {
    ...plan, days: [day(0, { windDown: at(22, 30), free: [window(at(20, 10), 140)] })],
    tasks: [task("a", at(23, 30), action("a", 120))],
  };
  const result = compareAnswers(plan, [{ id: "event", answers: [{ id: "accept", input: confirmed }] }]);
  expect(decideDay(plan)).toEqual(before);
  expect(before.next).toMatchObject({ kind: "start", block: { start: at(19) } });
  const after = result.contact?.answers[0]?.decision;
  expect(after).toEqual(decideDay(confirmed));
  expect(after?.next).toMatchObject({ kind: "wait", block: { start: at(20, 10) } });
  expect(after?.outlooks[0]).toMatchObject({ remainingMinutes: 120, outlook: "short" });
  expect(after?.blocks.every(b => b.end <= at(22))).toBe(true);
});

it("試算で条件を満たせなかった答えを順位や用件の判定に使わない", () => {
  const result = compareAnswers(evening(), [{ id: "event", answers: [
    { id: "invalid", input: evening(60), applicable: day => day.blocks.length < 3 },
    { id: "valid", input: evening(10), applicable: day => day.blocks.length === 3 },
  ] }]);
  expect(result.card).toMatchObject({ id: "event", score: 2, answers: [{ id: "valid" }] });
  expect(result.contact).toBeNull();
});
