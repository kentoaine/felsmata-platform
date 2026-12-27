import { expect, it } from "vitest";
import {
  decideDay, estimateCapacity, legacyCapacity, projectCapacity, verifyDecision,
  type ActionWork, type Capacity, type DayDecision, type EngineInput,
} from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "./fixtures.js";

const usual = estimateCapacity({
  version: 1, sleep: { nights: 28, lastNight: 60, debt: 60, regularity: 60 },
  recovery: { days: 60, hrv: 60, restingHeartRate: 60 },
});
const missing = estimateCapacity({ version: 1 });
const legacy = legacyCapacity({ rest: "usual" });
const body = (id: string, minutes: number): ActionWork => ({
  ...action(id, minutes, 1), demand: { cognitive: 1, physical: 3, emotional: 1 },
});
const minutes = (decision: DayDecision, id: string) => decision.blocks
  .filter(b => b.taskId === id).reduce((sum, b) => sum + (b.end - b.start) / minute, 0);

function plan(capacity: Capacity, values: Partial<EngineInput>) {
  const engine = input({ days: [day(0, { capacity })], ...values });
  const result = decideDay(engine);
  expect(verifyDecision(engine, result)).toEqual([]);
  return result;
}

it.each(["cognitive", "physical"] as const)("重い作業の %s の上限を使い切っても、もう一方は独立に置ける", axis => {
  const capacity = { ...usual, [axis]: 0.5 };
  const result = plan(capacity, {
    tasks: [task("a", at(21), action("a", 120, 3)), task("b", at(21), body("b", 120))],
  });
  expect(minutes(result, "a")).toBe(axis === "cognitive" ? 90 : 120);
  expect(minutes(result, "b")).toBe(axis === "physical" ? 90 : 120);
  expect(result.usedMinutes).toBe(210);
  expect(result.outlooks.find(o => o.taskId === (axis === "cognitive" ? "a" : "b"))?.outlook).toBe("short");
});

it("頭も体も重い行動は両方の上限から引き、総量からは一度だけ引く", () => {
  const both = body("a", 60);
  both.demand.cognitive = 3;
  const result = plan(usual, {
    doneMinutesToday: 140, doneHeavyMinutesToday: { cognitive: 140, physical: 80 },
    tasks: [task("a", at(20), both), task("b", at(21), body("b", 100)), task("c", at(22), action("c", 80, 1))],
  });
  expect(minutes(result, "a")).toBe(40);
  expect(minutes(result, "b")).toBe(60);
  expect(minutes(result, "c")).toBe(60);
  expect(result.usedMinutes).toBe(300);
});

it("締切直前も合意済みの枠も上限を超えず、入らなかった合意を伝える", () => {
  const result = plan({ ...usual, time: 0.5 }, {
    doneMinutesToday: 140, tasks: [task("a", at(11), action("a", 30))],
    agreed: [{ actionId: "a0", start: at(9), minutes: 30 }],
  });
  expect(result.blocks).toEqual([]);
  expect(result.conflicts).toEqual([{ actionId: "a0", start: at(9) }]);
  expect(result.outlooks[0]?.outlook).toBe("short");
});

it.each([legacy, usual, missing])("ふだんの予定に推定幅で不足や相談を足さない（$source）", capacity => {
  const result = plan(capacity, { tasks: [task("a", at(20), action("a", 120, 3))] });
  expect(result.outlooks[0]).toMatchObject({ outlook: "ok", shortageMinutes: 0, remedies: [], todayMinutes: 120 });
});

it("幅の下側では明日だけに収まらない作業を前倒しするが、余白の判定は変えない", () => {
  const run = (capacity: Capacity) => plan(capacity, {
    days: [day(0, { capacity }), day(1, { capacity: projectCapacity(capacity, 1) })],
    tasks: [task("a", at(20, 0, 1), action("a", 240, 3))],
  });
  const known = run(usual), unknown = run(missing);
  expect(unknown.usedMinutes).toBeGreaterThan(known.usedMinutes);
  for (const result of [known, unknown]) {
    expect(result.outlooks[0]).toMatchObject({ outlook: "ok", shortageMinutes: 0, remedies: [] });
  }
});

it("前倒しのための空きがなくても明日の期待値に収まれば相談を出さない", () => {
  const result = plan(missing, {
    days: [day(0, { capacity: missing, free: [window(at(8), 5)] }), day(1, { capacity: projectCapacity(missing, 1) })],
    tasks: [task("a", at(20, 0, 1), action("a", 120, 3))],
  });
  expect(result.outlooks[0]).toMatchObject({ outlook: "ok", shortageMinutes: 0, remedies: [], todayMinutes: 0 });
});
