import {
  addDays, allocateDeadlines, localDate, localMinuteOfDay,
  type Block, type DeadlineAllocation, type FreeWindow, type RhythmInput, type RhythmPlan,
} from "@felsmata/rhythm";
import { minutesForActions } from "./task-actions";

const TIGHT_RATIO = 0.7;
const TIGHT_SPARE_DAYS = 1;
const DATE_ONLY_MINUTE = 23 * 60 + 59;
export const RISK_LEVELS = ["behind", "tight", "on_track", "unknown"] as const;
export interface DeadlineRisk {
  taskId: string;
  level: typeof RISK_LEVELS[number];
  shortageMinutes?: number;
  projection?: { todayActions: number; remainingOnEve: number };
}

function levelFor(row: DeadlineAllocation, slots: number[]): DeadlineRisk["level"] {
  if (!row.horizonComplete || row.provisional) return "unknown";
  if (row.unplacedActions > 0) return "behind";
  let total = 0;
  let spareDays = 0;
  for (const count of slots) {
    if (total >= row.remainingActions) spareDays++;
    total += count;
  }
  return row.remainingActions / total > TIGHT_RATIO || spareDays <= TIGHT_SPARE_DAYS ? "tight" : "on_track";
}

export function deadlineSpread(input: RhythmInput, plan: RhythmPlan, blocks: readonly Block[], windows: FreeWindow[] = []) {
  const held = blocks.flatMap(({ taskId, kind, start, end }) => kind === "focus" && taskId ? [{ taskId, start, end }] : []);
  return allocateDeadlines(input, windows.map(w => [w.start, w.end]), Date.parse(plan.wakeTomorrow), held, input.tasks);
}

/** 通話では合意した枠だけを固定し、未合意の案は今日の空きも含めて締切順に配り直す。 */
export function deadlineRisks(input: RhythmInput, plan: RhythmPlan, windows: FreeWindow[], agreed: Block[],
  bedtimes: ReadonlyMap<string, string>, unfinished: string[]): DeadlineRisk[] {
  const today = localDate(Date.parse(input.now), input.timeZone);
  const eve = (due: number) => addDays(localDate(due, input.timeZone), -1);
  const tasks = input.tasks.flatMap(task => {
    if (!task.dueAt) return [];
    const due = Date.parse(task.dueAt);
    if (!Number.isFinite(due)) return [];
    if (localMinuteOfDay(due, input.timeZone) !== DATE_ONLY_MINUTE) return [task];
    const date = eve(due);
    const workUntil = date < input.date ? input.now : date === input.date ? plan.latestBedtime : bedtimes.get(date);
    return [{ ...task, workUntil }];
  });
  const results = new Map<string, DeadlineRisk>();
  if (tasks.length) {
    const { allocations, availableByTask } = deadlineSpread({ ...input, tasks }, plan, agreed, windows);
    for (const row of allocations) {
      const { taskId, remainingActions, days } = row;
      const level = levelFor(row, availableByTask.get(taskId) ?? []);
      const risk: DeadlineRisk = { taskId, level };
      if (level === "behind") risk.shortageMinutes = minutesForActions(row.unplacedActions);
      const before = eve(Date.parse(row.dueAt));
      if ((level === "behind" || level === "tight") && before > today && today === input.date) {
        const later = days.filter(day => day.date > today && day.date < before);
        const remainingOnEve = remainingActions - later.reduce((n, day) => n + day.actionCount, 0);
        if (remainingOnEve > 0) risk.projection = { todayActions: row.todayActions, remainingOnEve };
      }
      results.set(taskId, risk);
    }
  }
  return unfinished.map(taskId => results.get(taskId) ?? { taskId, level: "unknown" });
}
