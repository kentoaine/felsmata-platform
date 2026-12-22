import { MINUTE, addDays, median } from "./time.js";
import type { RhythmInput, TaskItem } from "./types.js";

export interface ThroughputEstimate {
  fromDate: string;
  throughDate: string;
  observedDays: number;
  minutesPerObservedDay: number;
}

/** Canonical, corrected work logs only. Both endpoints are inclusive local dates. */
export function estimateThroughput(date: string, logs: readonly { workDate: unknown; minutes: unknown }[]): ThroughputEstimate | undefined {
  const completedDays = 6;
  const fromDate = addDays(date, -completedDays), throughDate = addDays(date, -1);
  const days = new Set(Array.from({ length: completedDays }, (_, index) => addDays(fromDate, index)));
  const daily = new Map<string, number>();
  for (const { workDate, minutes } of logs) {
    if (typeof workDate !== "string" || !days.has(workDate) ||
        typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 0 || minutes > 1440) continue;
    daily.set(workDate, (daily.get(workDate) ?? 0) + minutes);
  }
  const totals = [...daily.values()].filter(minutes => minutes <= 1440);
  if (totals.length < 3) return undefined;
  const typical = median(totals);
  return typical === null ? undefined : { fromDate, throughDate, observedDays: totals.length, minutesPerObservedDay: Math.round(typical) };
}

export interface DelayedTaskProposal {
  taskId: string;
  dueAt?: string;
  missedStart?: string;
  nextAction: string;
  remainingActions: number;
  suggestBreakdown: boolean;
}

/** 未着手の行動はそのまま次の候補にする。分け直すかは本人が決める。 */
export function delayedTaskProposals(tasks: readonly TaskItem[], now: string, published: RhythmInput["previousWork"] = []): DelayedTaskProposal[] {
  const at = Date.parse(now);
  const elapsed = published.filter(slot => Date.parse(slot.end) > Date.parse(slot.start) && Math.min(Date.parse(slot.end), Date.parse(slot.start) + 10 * MINUTE) <= at)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.start.localeCompare(b.start));
  const deadline = (proposal: DelayedTaskProposal) => proposal.dueAt ? Date.parse(proposal.dueAt) : Infinity;
  return tasks.flatMap(task => {
    const { dueAt, remainingActions } = task;
    const missedStart = task.status === "open" || task.status === "planned" ? elapsed.find(slot => slot.taskId === task.id)?.start : undefined;
    const overdue = dueAt !== undefined && Date.parse(dueAt) < at;
    if ((!overdue && !missedStart) || task.provisional || !Number.isSafeInteger(remainingActions) || remainingActions < 1) return [];
    return [{ taskId: task.id, ...(dueAt ? { dueAt } : {}), ...(missedStart ? { missedStart } : {}),
      nextAction: task.firstStep?.trim() || task.title, remainingActions, suggestBreakdown: task.splittable !== false }];
  }).sort((a, b) => deadline(a) - deadline(b) || a.taskId.localeCompare(b.taskId, "en"));
}
