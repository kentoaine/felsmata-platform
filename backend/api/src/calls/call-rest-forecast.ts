import { localDate, localMinuteOfDay, planDayStart, type DayDecision } from "@felsmata/rhythm";
import type { DayPlanInput } from "../planning/day-plan";
import { prepareDay, projectDays, type PreparedDay } from "../planning/day-projection";
import { deadlineRisks } from "../planning/deadline-risk";

export const MAX_DEADLINE_NOTES = 3;

export interface RestForecast {
  remainingMinutes: number;
  tomorrowMinutes: number;
  shortageMinutes: number;
}

export function restForecast(input: DayPlanInput, prepared: PreparedDay, decision: DayDecision) {
  const result = new Map<string, RestForecast>();
  const { today, future, tasks } = prepared;
  const next = future[0];
  const now = Date.parse(input.now);
  if (!next || !input.future?.calendarChecked || localDate(now, input.timeZone) !== today.date) return result;
  const start = planDayStart(next.date, input.timeZone);
  const due = decision.outlooks.filter(row =>
    !row.estimated && row.outlook !== "unknown" && row.dueAt >= start && localDate(row.dueAt, input.timeZone) === next.date
      && localMinuteOfDay(row.dueAt, input.timeZone) !== 23 * 60 + 59)
    .sort((a, b) => a.dueAt - b.dueAt || a.taskId.localeCompare(b.taskId, "en"));
  if (!due.length) return result;

  const until = new Map<string, number>();
  for (const d of input.declined ?? []) until.set(d.actionId, Math.max(until.get(d.actionId) ?? 0, Date.parse(d.until)));
  for (const task of tasks) {
    for (const action of task.actions) until.set(action.id, Math.max(start, until.get(action.id) ?? 0));
  }
  const resting = { ...input, declined: [...until].map(([actionId, end]) => ({ actionId, until: new Date(end).toISOString() })) };
  const alternative = prepareDay(resting, { ...prepared, today: { ...today, free: [], freeMinutes: 0 } });
  const { tomorrow, spread, decision: revision } = projectDays(resting, { ...alternative, future: [next] });
  if (!tomorrow) return result;
  const risks = deadlineRisks(alternative.open, revision, spread, today.date, now, input.timeZone);
  const conflicts = new Set(tomorrow.conflicts.map(c => c.actionId));
  for (const { taskId, remainingMinutes } of due.slice(0, MAX_DEADLINE_NOTES)) {
    const item = spread.find(row => row.taskId === taskId);
    if (!item?.horizonComplete || tasks.find(t => t.id === taskId)?.actions.some(a => conflicts.has(a.id))) continue;
    const minutes = item.days.find(d => d.date === next.date)?.minutes ?? 0;
    const risk = risks.find(row => row.taskId === taskId);
    if (!risk || risk.level === "unknown" || minutes + item.unplacedMinutes !== remainingMinutes) continue;
    if (item.unplacedMinutes && !risk.shortageMinutes) continue;
    result.set(taskId, { remainingMinutes, tomorrowMinutes: minutes, shortageMinutes: risk.shortageMinutes ?? 0 });
  }
  return result;
}
