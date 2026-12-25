import { expect, it } from "vitest";
import { decideDay, estimateCapacity, projectSchedule, remainingTasks, verifyDecision, type ActionWork } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

const capacity = estimateCapacity({ version: 1 });
const days = [day(0, { capacity }), day(1, { capacity })];
const step = (order: number, after?: string[]): ActionWork => ({ ...action("a", 20, 1, order), after });
const work = (...steps: ActionWork[]) => input({ days, tasks: [task("a", at(20, 0, 1), ...steps)] });

it("同時刻の合意は文字コード順、独立した行動は木の順に置く", () => {
  const tasks = ["a", "A"].map(id => task(id, at(17), action(id, 20, 1)));
  const agreed = tasks.map(t => ({ actionId: t.id + "0", start: at(9), minutes: 20 }));
  const result = decideDay(input({ tasks, agreed }));
  expect(result.outlooks.map(o => o.taskId)).toEqual(["A", "a"]);
  expect(result.blocks.filter(b => b.agreed).map(b => b.actionId)).toEqual(["A0"]);
  const independent = work({ ...step(0, []), id: "z" }, { ...step(1, []), id: "A" });
  const { decision, futureDecisions } = projectSchedule(independent);
  expect([decision, ...futureDecisions].flatMap(d => d.blocks.map(b => b.actionId))).toEqual(["z", "A"]);
});

it("断った行動を待つ枝だけを止め、独立した枝を先に置く。合流は両方が終わるまで待つ", () => {
  const engine = work(step(0), step(1, ["a0"]), step(2, []), step(3, ["a1", "a2"]));
  engine.declined = [{ actionId: "a0", until: at(8, 0, 1) }];
  const { decision, forecast } = projectSchedule(engine);
  expect(decision.blocks.map(b => b.actionId)).toEqual(["a2"]);
  expect(decision.held.map(h => [h.actionId, h.why])).toEqual([
    ["a0", "declined"], ["a1", "waits_previous"], ["a3", "waits_previous"],
  ]);
  const tasks = remainingTasks(engine.tasks, decision);
  const tomorrow = forecast(0, { tasks, agreed: [], times: {} });
  expect(tomorrow.blocks.map(b => b.actionId)).toEqual(["a0", "a1", "a3"]);
  expect(verifyDecision(engine, { decision, futureDecisions: [tomorrow] })).toEqual([]);
  const missing = { ...tomorrow, blocks: tomorrow.blocks.filter(b => b.actionId !== "a1") };
  expect(verifyDecision(engine, { decision, futureDecisions: [missing] })).toEqual([
    { date: day(1).date, kind: "order", actionId: "a3" },
    { date: engine.date, kind: "outlook", taskId: "a" },
  ]);
});

it("木の後ろにある先行行動を先に置き、途中までしか進まなければ後続を置かない", () => {
  const engine = work(step(0, ["a1"]), { ...step(1, []), minutes: 60 });
  engine.days = [day(0, { capacity, free: [window(at(9), 50)] }), day(1, { capacity })];
  const { decision, forecast } = projectSchedule(engine);
  expect(decision.blocks).toMatchObject([{ actionId: "a1", part: { more: true } }]);
  const tasks = remainingTasks(engine.tasks, decision);
  const future = forecast(0, { tasks, agreed: [], times: {} });
  expect(future.blocks.map(b => b.actionId)).toEqual(["a1", "a0"]);
  expect(verifyDecision(engine, { decision, futureDecisions: [future] })).toEqual([]);
});

it("別の場所で働く行動は、先に空く場所から順に置く", () => {
  const engine = work({ ...step(0, []), place: "work" }, { ...step(1, []), place: "home" });
  engine.days = [day(0, { capacity, free: [window(at(9), 40), window(at(12), 40)] })];
  engine.places = [{ ...window(at(9), 40), kind: "home" }, { ...window(at(12), 40), kind: "work" }];
  const decision = decideDay(engine);
  expect(decision.blocks.map(b => b.actionId)).toEqual(["a1", "a0"]);
  expect(verifyDecision(engine, decision)).toEqual([]);
});

it("重い作業の上限に達した日でも、依存しない軽い作業を入れる。木順に戻したら待つ", () => {
  const run = (after?: string[]) => decideDay({
    ...work(action("a", 40, 3), step(1, after)), doneMinutesToday: 180, doneHeavyMinutesToday: { cognitive: 180, physical: 0 },
  });
  expect(run([]).blocks.map(b => b.actionId)).toEqual(["a1"]);
  expect(run().blocks).toEqual([]);
});

it.each(["cognitive", "physical"] as const)("翌日の %s の余力に収まらない枝と前提を、独立した軽作業より先に置く", axis => {
  const heavy = { ...step(1, ["a2"]), minutes: 120 };
  heavy.demand[axis] = 3;
  const engine = work({ ...step(0, []), minutes: 60 }, heavy, { ...step(2, []), minutes: 10 });
  engine.days = [
    day(0, { capacity, free: [window(at(9), 135)] }),
    day(1, { capacity: { ...capacity, [axis]: 0.45 } }),
  ];
  const schedule = projectSchedule(engine);
  expect(verifyDecision(engine, schedule)).toEqual([]);
  expect(schedule.decision.outlooks[0]?.shortageMinutes).toBe(0);
  expect(schedule.decision.blocks.map(b => b.actionId)).toEqual(["a2", "a1", "a1"]);
  expect(schedule.futureDecisions[0]?.blocks.some(b => b.actionId === "a0")).toBe(true);
});

it("合意した開始にはその行動の先行分だけを予約し、独立した枝の辞退には触れない", () => {
  const engine = work(step(0), step(1, []), step(2, ["a1"]));
  engine.agreed = [{ actionId: "a2", start: at(10), minutes: 20 }];
  engine.declined = [{ actionId: "a0", until: at(8, 0, 1) }];
  const decision = decideDay(engine);
  expect(decision.conflicts).toEqual([]);
  expect(decision.blocks).toMatchObject([{ actionId: "a1" }, { actionId: "a2", agreed: true, start: at(10) }]);
  expect(verifyDecision(engine, decision)).toEqual([]);
});

it("参照切れや循環のある枝を勝手に独立扱いしない", () => {
  const engine = work(step(0, ["a1"]), step(1, ["a0"]), step(2, ["missing"]), step(3, []), step(4));
  const result = decideDay(engine);
  expect(result.blocks.map(b => b.actionId)).toEqual(["a3"]);
  expect(result.held.map(b => b.why)).toEqual(Array<string>(4).fill("waits_previous"));
});

it("合意が入らなかった枝を翌日に動かさず、独立した枝だけを繰り越す", () => {
  const engine = work(step(0), step(1, []), step(2));
  engine.agreed = [{ actionId: "a0", start: at(10), minutes: 20 }];
  engine.days = [day(0, { capacity, free: [] }), day(1, { capacity })];
  const today = decideDay(engine);
  expect(today.conflicts).toHaveLength(1);
  expect(remainingTasks(engine.tasks, today)[0]?.actions.map(a => a.id)).toEqual(["a1"]);
});
