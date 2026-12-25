import { expect, it } from "vitest";
import { legacyCapacity, type ActionWork, type EngineInput, type Placed } from "../../src/index.js";
import { planningDays } from "../../src/day-engine/bands.js";
import { selectBlock } from "../../src/day-engine/choice.js";
import { action, at, day, input, task, window } from "./fixtures.js";

function choose(work: ActionWork, values: Partial<EngineInput>, blocks: Placed[] = [], must = false) {
  const plan = input(values);
  return selectBlock(plan, planningDays(plan).today, blocks, {
    task: task(work.taskId, at(22, 30), work), action: work, must, budget: work.minutes, harder: false,
  });
}

function fixed(start: number, minutes: number, need: Placed["need"]): Placed {
  return {
    ...window(start, minutes), need, agreed: true, starter: false, reasons: [{ kind: "agreed" }],
    taskId: "z", actionId: String(start), title: "準備", part: { index: 1, more: false },
  };
}

it("帯が下がる境界までの作業はそのまま入る。境界をまたぐ場合は低い方に合わせる", () => {
  const work = { ...action("a", 45, 3), splittable: false };
  const days = [day(0, { free: [window(at(11, 45), 55)] })];
  expect(choose(work, { days })?.end).toBe(at(12, 30));
  expect(choose(work, { days, now: at(11, 50) })).toBeUndefined();
  expect(choose({ ...work, splittable: true }, { days, now: at(11, 50) })?.end).toBe(at(12, 25));
});

it("置き済みの枠の前後で50分の連続作業を超えず、直後10分を空ける", () => {
  const work = { ...action("a", 25), splittable: false };
  const days = [day(0, { free: [window(at(9), 90)] })];
  expect(choose(work, { days }, [fixed(at(9), 50, 2)])?.start).toBe(at(10));
  expect(choose(work, { days }, [fixed(at(9, 30), 50, 2)])).toBeUndefined();
  expect(choose(work, { days }, [fixed(at(9, 35), 50, 2)])?.start).toBe(at(9));
  const tight = [day(0, { free: [window(at(9), 85)] })];
  expect(choose(work, { days: tight }, [fixed(at(9), 20, 2), fixed(at(9, 45), 20, 2)])).toBeUndefined();
});

it("寝不足の朝は重い作業の間に60分か軽い行動が要り、重い作業の直後は10分休む", () => {
  const values = { now: at(9, 30), days: [day(0, { capacity: legacyCapacity({ rest: "very_short" }) })] };
  const prior = fixed(at(9, 30), 25, 3);
  expect(choose(action("a", 25, 3), values, [prior])?.start).toBe(at(10, 55));
  expect(choose(action("a", 5, 1), values, [prior])?.start).toBe(at(10, 5));
  expect(choose(action("a", 25, 3), values, [prior, fixed(at(10, 5), 5, 1)])?.start).toBe(at(10, 10));
  expect(choose(action("a", 25, 3), values, [prior, fixed(at(10, 5), 5, 2)])?.start).toBe(at(10, 55));
});

it("5分の返信には短い空きを選び、希望の場所と避けたい時間を区別する", () => {
  const days = [day(0, { free: [window(at(8), 60), window(at(9, 10), 10)] })];
  const reply = choose(action("a", 5, 1), { days });
  expect(reply).toMatchObject({ start: at(9, 10), end: at(9, 15) });
  expect(reply?.reasons).toContainEqual({ kind: "fits_gap", minutes: 10 });
  const times = { 2: { suits: [{ ...window(at(8, 30), 30), source: "place" }], avoid: [] } } satisfies EngineInput["times"];
  expect(choose(action("a"), { days, times })?.reasons).toContainEqual({ kind: "suits_place" });
  const avoided = { days, times: { 2: { suits: [], avoid: [window(at(8), 120)] } } };
  expect(choose(action("a"), avoided)).toBeUndefined();
  expect(choose(action("a"), avoided, [], true)?.reasons).toContainEqual({ kind: "over_avoid" });
});
