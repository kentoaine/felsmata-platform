import { deepStrictEqual } from "node:assert/strict";
import {
  estimateCapacity, projectCapacity, projectSchedule, remainingTasks, verifyDecision,
  type CapacitySignals, type DayDecision, type EngineInput, type EngineTask, type LegacyCapacityInput,
} from "../../src/index.js";
import { action, at, day, input, task, window } from "../day-engine/fixtures.js";
import { changedMinutes, metrics, type Allocation } from "./metrics.js";

type Work = Pick<DayDecision, "blocks" | "conflicts">;
export interface Projection<T extends Work = Work> {
  decision: T;
  forecast: (index: number, work: Pick<EngineInput, "tasks" | "agreed" | "times">) => T;
}
export type Schedule<T extends Work = Work> = (input: EngineInput, rest: LegacyCapacityInput["rest"]) => Projection<T>;

const due = at(17, 0, 4);
const steps = [
  ["調査", 150, 2], ["構成", 90, 3], ["執筆", 180, 3], ["推敲", 90, 2],
] as const;
export const report = task("report", due, ...steps.map(([title, minutes, demand], order) => ({
  ...action("report", minutes, demand, order), title,
})));

export function morning(offset: number, tasks: EngineTask[]) {
  const short = offset === 2;
  const sleep = { lastNight: short ? 0 : 60, debt: short ? 45 : 60, regularity: 60, nights: 28 };
  const signals: CapacitySignals = { version: 1, sleep, recovery: { days: 30, hrv: 60, restingHeartRate: 60 } };
  const capacity = estimateCapacity(signals);
  const days = Array.from({ length: 5 - offset }, (_, index) => {
    const i = offset + index;
    const free = i === 3 && offset >= 3
      ? [window(at(9, 0, i), 45), window(at(20, 0, i), 45)]
      : [window(at(9, 0, i), 180), window(at(14, 0, i), 120), window(at(19, 0, i), 120)];
    return day(i, { free, capacity: projectCapacity(capacity, index, { sleep }) });
  });
  const today = days[0];
  if (!today) throw new RangeError("月曜から金曜までを指定してください");
  const engine = input({ now: at(8, 0, offset), date: today.date, days, tasks });
  const rest: LegacyCapacityInput["rest"] = short ? "very_short" : "usual";
  return { engine, rest };
}

export function replay<T extends Work>(schedule: Schedule<T>, check?: (input: EngineInput, days: T[]) => void) {
  let tasks: EngineTask[] = [report];
  let previous: Allocation[] = [];
  let changes = 0;
  const executed: Allocation[] = [];
  for (let offset = 0; offset < 5; offset++) {
    const { engine, rest } = morning(offset, tasks);
    const { decision, forecast } = schedule(engine, rest);
    const decisions = [decision];
    tasks = remainingTasks(tasks, decision);
    let pending = tasks;
    for (let index = 0; index < engine.days.length - 1; index++) {
      const later = forecast(index, { tasks: pending, agreed: [], times: {} });
      decisions.push(later);
      pending = remainingTasks(pending, later);
    }
    check?.(engine, decisions);
    const current = engine.days.map(({ date, windDown }, i) => ({ date, windDown, blocks: decisions[i]?.blocks ?? [] }));
    if (offset > 0) changes += changedMinutes(previous.slice(1), current);
    const today = current[0];
    if (!today) throw new RangeError("評価日に空きの定義がありません");
    executed.push(today);
    previous = current;
  }
  return { executed, metrics: metrics(executed, report.actions, due, changes) };
}

export function currentWeek() {
  return replay(projectSchedule, (engine, [decision, ...futureDecisions]) => {
    if (!decision) throw new RangeError("今日の計画がありません");
    deepStrictEqual(verifyDecision(engine, { decision, futureDecisions }), []);
  });
}
