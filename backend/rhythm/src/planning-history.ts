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
  steps: { title: string; estimatedMinutes: number }[];
  unproposedMinutes: number;
}

/** Draft the next few steps for review. Historical work and the original deadline stay on the parent. */
export function delayedTaskProposals(tasks: readonly TaskItem[], now: string, published: RhythmInput["previousWork"] = []): DelayedTaskProposal[] {
  const at = Date.parse(now);
  const elapsed = published.filter(slot => Date.parse(slot.end) > Date.parse(slot.start) && Date.parse(slot.start) + 10 * MINUTE <= at)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.start.localeCompare(b.start));
  const deadline = (proposal: DelayedTaskProposal) => proposal.dueAt ? Date.parse(proposal.dueAt) : Infinity;
  return tasks.flatMap(task => {
    const { dueAt, remainingMinutes } = task;
    const missedStart = task.status === "open" || task.status === "planned" ? elapsed.find(slot => slot.taskId === task.id)?.start : undefined;
    const overdue = dueAt !== undefined && Date.parse(dueAt) < at;
    const minimum = task.minBlockMinutes ?? 5;
    if ((!overdue && !missedStart) || task.splittable === false || task.remainingEstimated ||
        !Number.isInteger(minimum) || minimum < 1 || !Number.isInteger(remainingMinutes) || remainingMinutes < 2 * minimum) return [];
    const block = Math.max(15, minimum);
    const count = Math.min(3, Math.floor(remainingMinutes / minimum), Math.max(2, Math.ceil(remainingMinutes / block)));
    const remainder = remainingMinutes - count * block;
    const unproposedMinutes = remainder >= minimum ? remainder : 0;
    const proposed = remainingMinutes - unproposedMinutes;
    const titles = [task.firstStep?.trim() || "次に進める箇所を一つ選ぶ", "選んだ箇所を一区切り進める", "進めた箇所を見直す"];
    const steps = titles.slice(0, count).map((title, index) => ({
      title, estimatedMinutes: Math.floor(proposed / count) + (index < proposed % count ? 1 : 0),
    }));
    return [{ taskId: task.id, ...(dueAt ? { dueAt } : {}), ...(missedStart ? { missedStart } : {}), steps, unproposedMinutes }];
  }).sort((a, b) => deadline(a) - deadline(b) || a.taskId.localeCompare(b.taskId, "en"));
}
