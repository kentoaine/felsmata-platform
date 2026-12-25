import { deepStrictEqual } from "node:assert/strict";
import {
  addDays, estimateCapacity, planDayStart, projectCapacity, projectSchedule, remainingTasks, tryChange, verifyDecision,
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
  ...action("report", minutes, demand, order), title, goalId: title, after: order ? ["report" + String(order - 1)] : [],
})));

const slides = task("slides", due,
  { ...action("slides", 90, 3), title: "説明する項目を選ぶ", goalId: "骨子", after: [] },
  { ...action("slides", 120, 3, 1), title: "発表資料を作る", goalId: "資料", after: ["slides0"] },
  { ...action("slides", 60, 2, 2), title: "参考図を添える", goalId: "資料", after: ["slides1"],
    minutesSource: "table", skippable: true, aiAssist: "prep" });

interface Scenario {
  name: string;
  tasks: EngineTask[];
  declineOn?: number;
  noScores?: boolean;
  persistentDebt?: boolean;
}

const standard: Scenario = { name: "4工程", tasks: [report] };
export const scenarios: Scenario[] = [
  standard, { name: "2件競合", tasks: [report, slides] },
  { ...standard, name: "水曜辞退", declineOn: 2 },
  { ...standard, name: "点数なし", noScores: true },
  { ...standard, name: "負債継続", persistentDebt: true },
  { name: "競合と辞退", tasks: [report, slides], declineOn: 2 },
];

export function morning(offset: number, tasks: EngineTask[], scenario = standard) {
  const short = offset === 2;
  const debt = scenario.persistentDebt ? 20 : short ? 45 : 60;
  const sleep = { lastNight: short ? 0 : 60, debt, regularity: 60, nights: 28 };
  const signals: CapacitySignals = { version: 1, sleep, recovery: { days: 30, hrv: 60, restingHeartRate: 60 } };
  const capacity = estimateCapacity(scenario.noScores ? undefined : signals);
  const days = Array.from({ length: 5 - offset }, (_, index) => {
    const i = offset + index;
    const free = i === 3 && offset >= 3
      ? [window(at(9, 0, i), 45), window(at(20, 0, i), 45)]
      : [window(at(9, 0, i), 180), window(at(14, 0, i), 120), window(at(19, 0, i), 120)];
    return day(i, { free, capacity: projectCapacity(capacity, index) });
  });
  const today = days[0];
  if (!today) throw new RangeError("月曜から金曜までを指定してください");
  const engine = input({ now: at(8, 0, offset), date: today.date, days, tasks });
  if (offset === scenario.declineOn) {
    const until = planDayStart(addDays(today.date, 1), engine.timeZone);
    engine.declined = tasks.flatMap(t => t.actions.map(a => ({ actionId: a.id, until })));
  }
  const rest: LegacyCapacityInput["rest"] = scenario.noScores ? "unknown" : short ? "very_short" : "usual";
  return { engine, rest };
}

export function replay<T extends Work>(schedule: Schedule<T>, check?: (input: EngineInput, days: T[]) => void, scenario = standard) {
  let tasks = scenario.tasks;
  let previous: Allocation[] = [];
  let changes = 0;
  const executed: Allocation[] = [];
  for (let offset = 0; offset < 5; offset++) {
    const { engine, rest } = morning(offset, tasks, scenario);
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
  return { executed, metrics: metrics(executed, scenario.tasks.flatMap(t => t.actions), due, changes) };
}

export function currentWeek(scenario = standard) {
  let slack: (number | null)[] | undefined;
  let resolved = 0, offered = 0;
  const result = replay(projectSchedule, (engine, [decision, ...futureDecisions]) => {
    if (!decision) throw new RangeError("今日の計画がありません");
    deepStrictEqual(verifyDecision(engine, { decision, futureDecisions }), []);
    slack ??= decision.milestones.map(m => m.plannedDay === null ? null : m.slackDays);
    for (const option of decision.alternatives) {
      const trial = tryChange(engine, option);
      deepStrictEqual(trial.violations, []);
      deepStrictEqual([trial.resolves, trial.shortageAfter], [option.resolves, option.shortageAfter]);
      offered++;
      if (trial.resolves) resolved++;
    }
  }, scenario);
  return { ...result, slack: slack ?? [], resolved, offered };
}
