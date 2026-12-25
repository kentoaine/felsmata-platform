import { expect, it } from "vitest";
import { projectSchedule } from "../../src/index.js";
import { at, minute, window } from "../day-engine/fixtures.js";
import { currentWeek, morning, replay, report } from "./friday.js";
import { changedMinutes, metrics, type Allocation } from "./metrics.js";

const block = (actionId: string, start: number, minutes: number) => ({ actionId, ...window(start, minutes) });
const day = (offset: number, ...blocks: Allocation["blocks"]) => ({ date: String(offset), windDown: at(22, 0, offset), blocks });

it("締切前24時間と就寝準備の30分前にかかる部分だけを分単位で数える", () => {
  const actions = [{ id: "a", minutes: 60 }, { id: "b", minutes: 20 }];
  const work = [day(0, block("a", at(21), 60)), day(1, block("b", at(21, 20, 1), 20))];
  const results = metrics(work, actions, at(21, 40, 1), 31);
  expect(results).toEqual({ daily: [60, 20], onTime: true, buffer: 40, peak: 60, share: 0.5, changes: 31 });
  expect(metrics(work, actions, at(21, 40, 1) - minute, 0).onTime).toBe(false);
  expect(metrics(work.slice(0, 1), actions, at(21, 40, 1), 0).onTime).toBe(false);
});

it("同じ日の時刻変更は数えず、日を動かした分は移動元と移動先で二重に数えない", () => {
  const before = [day(0, block("a", at(9), 60)), day(1, block("b", at(10), 30))];
  const after = [day(0, block("a", at(10), 40)), day(1, block("a", at(11), 20), block("b", at(12), 30))];
  expect(changedMinutes(before, after)).toBe(20);
  expect(changedMinutes(after, before)).toBe(20);
  expect(changedMinutes(before, [])).toBe(90);
  expect(changedMinutes([], before)).toBe(90);
});

it("水曜の余力低下と木曜朝に増えた予定に対応し、4工程を順に金曜17時までに完了する", () => {
  const result = currentWeek();
  const expected = report.actions.map(a => a.id);
  const actual = [...new Set(result.executed.flatMap(d => d.blocks.map(b => b.actionId)))];
  expect(actual).toEqual(expected);
  expect(result.metrics).toMatchObject({ onTime: true, buffer: 0 });
  expect(result.metrics.share).toBeLessThan(0.273);
  expect(result.metrics.peak).toBeLessThan(162);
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
