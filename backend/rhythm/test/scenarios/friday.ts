import { deepStrictEqual } from "node:assert/strict";
import {
  addDays, estimateCapacity, planDayStart, projectCapacity, projectSchedule, remainingTasks, summarizeCapacity, tryChange, verifyDecision,
  type CapacitySignals, type DayDecision, type EngineInput, type EngineTask, type LegacyCapacityInput,
} from "../../src/index.js";
import { action, at, day, input, minute, task, window } from "../day-engine/fixtures.js";
import { changedMinutes, metrics, shortageResults, type Allocation } from "./metrics.js";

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

const moving = task("moving", due,
  { ...action("moving", 90, 1), title: "機材を梱包する", goalId: "梱包", after: [],
    demand: { cognitive: 1, physical: 3, emotional: 1 } },
  { ...action("moving", 120, 1, 1), title: "機材を搬入する", goalId: "搬入", after: ["moving0"],
    demand: { cognitive: 1, physical: 3, emotional: 1 } });

const interview = task("interview", at(9, 0, 1),
  { ...action("interview", 65), title: "質問をまとめる", goalId: "準備", after: [],
    demand: { cognitive: 2, physical: 1, emotional: 3 } },
  { ...action("interview", 60, 2, 1), title: "話を聞く", goalId: "記録", after: ["interview0"], splittable: false },
  { ...action("interview", 55, 3, 2), title: "資料を確認する", goalId: "記録", after: ["interview0"] },
  { ...action("interview", 45, 2, 3), title: "記録を提出する", goalId: "記録", after: ["interview1", "interview2"] });

interface Scenario {
  name: string;
  tasks: EngineTask[];
  calm?: boolean;
  mondayAgreed?: EngineInput["agreed"];
  declineOn?: number;
  noScores?: boolean;
  persistentDebt?: boolean;
  resetDebt?: boolean;
  stopAfter?: { day: number; minutes: number };
}

const standard: Scenario = { name: "4工程", tasks: [report] };
export const original: Scenario = { ...standard, name: "旧条件", resetDebt: true };
export const interrupted: Scenario = { ...standard, name: "火曜中断", stopAfter: { day: 1, minutes: 60 } };
export const scenarios: Scenario[] = [
  standard, { name: "2件競合", tasks: [report, slides] },
  { ...standard, name: "水曜辞退", declineOn: 2 },
  { ...standard, name: "点数なし", noScores: true },
  { ...standard, name: "負債継続", persistentDebt: true },
  { name: "競合と辞退", tasks: [report, slides], declineOn: 2 },
  interrupted,
  { name: "頭と体", tasks: [report, moving] },
  { ...standard, name: "平穏", calm: true },
  { name: "複数締切", tasks: [report, interview], mondayAgreed: [{ actionId: "interview0", start: at(9), minutes: 15 }] },
];

export function morning(offset: number, tasks: EngineTask[], scenario = standard) {
  const short = !scenario.calm && offset === 2;
  const debt = scenario.persistentDebt ? 20 : short || (offset > 2 && !scenario.calm && !scenario.resetDebt) ? 45 : 60;
  const sleep = { lastNight: short ? 0 : 60, debt, regularity: 60, nights: 28 };
  const signals: CapacitySignals = { version: 1, sleep, recovery: { days: 30, hrv: 60, restingHeartRate: 60 } };
  const reference = estimateCapacity(signals);
  const capacity = scenario.noScores ? estimateCapacity(undefined) : reference;
  const days = Array.from({ length: 5 - offset }, (_, index) => {
    const i = offset + index;
    const free = !scenario.calm && i === 3 && offset >= 3
      ? [window(at(9, 0, i), 45), window(at(20, 0, i), 45)]
      : [window(at(9, 0, i), 180), window(at(14, 0, i), 120), window(at(19, 0, i), 120)];
    return day(i, { free, capacity: projectCapacity(capacity, index) });
  });
  const today = days[0];
  if (!today) throw new RangeError("月曜から金曜までを指定してください");
  const engine = input({ now: at(8, 0, offset), date: today.date, days, tasks });
  if (offset === 0 && scenario.mondayAgreed) engine.agreed = scenario.mondayAgreed;
  if (offset === scenario.declineOn) {
    const until = planDayStart(addDays(today.date, 1), engine.timeZone);
    engine.declined = tasks.flatMap(t => t.actions.map(a => ({ actionId: a.id, until })));
  }
  const rest: LegacyCapacityInput["rest"] = scenario.noScores ? "unknown" : short ? "very_short" : "usual";
  return { engine, rest, low: summarizeCapacity(reference).level === "low" };
}

function completed(blocks: DayDecision["blocks"], minutes: number) {
  let left = minutes;
  return blocks.flatMap(b => {
    if (left <= 0) return [];
    const end = Math.min(b.end, b.start + left * minute);
    left -= (end - b.start) / minute;
    return [{ ...b, end }];
  });
}

export function replay<T extends Work>(schedule: Schedule<T>, check?: (input: EngineInput, days: T[]) => void, scenario = standard,
  remaining = remainingTasks) {
  let tasks = scenario.tasks;
  let previous: Allocation[] = [];
  let changes = 0, unplacedChanges = 0;
  const executed: Allocation[] = [];
  for (let offset = 0; offset < 5; offset++) {
    const { engine, rest, low } = morning(offset, tasks, scenario);
    const { decision, forecast } = schedule(engine, rest);
    const decisions = [decision];
    let pending = remaining(tasks, decision);
    for (let index = 0; index < engine.days.length - 1; index++) {
      const next = engine.days[index + 1];
      const later = forecast(index, { tasks: pending, agreed: next?.agreed ?? [], times: next?.times ?? {} });
      decisions.push(later);
      pending = remaining(pending, later);
    }
    check?.(engine, decisions);
    const current = engine.days.map(({ date, windDown }, i) => ({ date, windDown, blocks: decisions[i]?.blocks ?? [] }));
    if (offset > 0) {
      const delta = changedMinutes(previous.slice(1), current);
      changes += delta.changed;
      unplacedChanges += delta.unplaced;
    }
    const today = current[0];
    if (!today) throw new RangeError("評価日に空きの定義がありません");
    const limit = scenario.stopAfter;
    const blocks = limit?.day === offset ? completed(decision.blocks, limit.minutes) : decision.blocks;
    tasks = remaining(tasks, { blocks, conflicts: decision.conflicts });
    executed.push({ ...today, blocks, low });
    previous = current;
  }
  const work = scenario.tasks.flatMap(t => t.actions.map(a => ({ ...a, dueAt: t.dueAt })));
  return { executed, metrics: metrics(executed, work, due, changes, unplacedChanges) };
}

export interface WeekEngine {
  projectSchedule: Schedule<DayDecision>;
  remainingTasks: typeof remainingTasks;
  verifyDecision: typeof verifyDecision;
  tryChange: typeof tryChange;
}

export function currentWeek(scenario = standard, version: WeekEngine = { projectSchedule, remainingTasks, verifyDecision, tryChange }) {
  const mornings: DayDecision[] = [];
  const result = replay(version.projectSchedule, (engine, [decision, ...futureDecisions]) => {
    if (!decision) throw new RangeError("今日の計画がありません");
    deepStrictEqual(version.verifyDecision(engine, { decision, futureDecisions }), []);
    mornings.push(decision);
    for (const option of decision.alternatives) {
      const trial = version.tryChange(engine, option);
      deepStrictEqual(trial.violations, []);
      deepStrictEqual([trial.resolves, trial.shortageAfter], [option.resolves, option.shortageAfter]);
    }
  }, scenario, version.remainingTasks);
  const slack = mornings[0]?.milestones.map(m => m.plannedDay === null ? null : m.slackDays) ?? [];
  return { ...result, slack, ...shortageResults(mornings) };
}
