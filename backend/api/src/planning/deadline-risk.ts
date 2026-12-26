import { addDays, localDate, type DayDecision, type Outlook } from "@felsmata/rhythm";
import type { SpreadItem } from "./day-plan";
import type { PlanningTask } from "../models";

export const RISK_LEVELS = ["behind", "tight", "on_track", "unknown"] as const;
export interface DeadlineRisk {
  taskId: string;
  level: typeof RISK_LEVELS[number];
  shortageMinutes?: number;
  projection?: { todayActions: number; remainingOnEve: number };
}

const levels: Record<Outlook["outlook"], DeadlineRisk["level"]> = {
  ok: "on_track", tight: "tight", short: "behind", overdue: "behind", unknown: "unknown",
};

export function deadlineRisks(tasks: PlanningTask[], decision: Pick<DayDecision, "outlooks">, spread: SpreadItem[],
  date: string, now: number, timeZone: string): DeadlineRisk[] {
  const outlooks = new Map(decision.outlooks.map(o => [o.taskId, o]));
  const today = localDate(now, timeZone);
  return tasks.map(({ id: taskId }) => {
    const row = outlooks.get(taskId);
    if (!row) return { taskId, level: "unknown" };
    const risk: DeadlineRisk = { taskId, level: levels[row.outlook] };
    if (row.shortageMinutes > 0) risk.shortageMinutes = row.shortageMinutes;
    const before = addDays(localDate(row.dueAt, timeZone), -1);
    const item = spread.find(s => s.taskId === taskId);
    if (item && (risk.level === "behind" || risk.level === "tight") && before > today && today === date) {
      const later = item.days.filter(d => d.date > today && d.date < before);
      const remainingOnEve = item.remainingActions - later.reduce((sum, d) => sum + d.actionCount, 0);
      if (remainingOnEve > 0) risk.projection = { todayActions: item.todayActions, remainingOnEve };
    }
    return risk;
  });
}
