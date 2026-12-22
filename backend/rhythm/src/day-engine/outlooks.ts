import type { ActionWork } from "../action-work.js";
import { selectBlock } from "./choice.js";
import { cutoff, deadlines, dueSoon, spent, type Deadline } from "./deadlines.js";
import type { Placement } from "./placement.js";
import type { DayDecision, Outlook, Remedy } from "./types.js";

function preparationHelps(plan: Placement, row: Deadline, blocked: ActionWork | undefined, shortage: number) {
  const { input, fixed, days } = plan;
  const actions = row.task.actions.map(a => {
    if (a.aiAssist !== "prep" || a.minutes <= 5 || fixed.some(b => b.actionId === a.id)) return a;
    return { ...a, minutes: a.minutes - 1 };
  });
  if (!actions.some((a, i) => a !== row.task.actions[i])) return false;
  const tasks = input.tasks.map(t => t === row.task ? { ...t, actions } : t);
  const trial = deadlines({ ...input, tasks }, days, fixed).find(d => d.task.id === row.task.id);
  const stillBlocked = actions.find(a => a.id === blocked?.id);
  return trial && Math.max(trial.summary.shortageMinutes, stillBlocked?.minutes ?? 0) < shortage;
}

function movingHelps(plan: Placement, row: Deadline) {
  const { input, fixed, days } = plan;
  const booked = new Set(fixed.map(b => b.taskId));
  return input.tasks.some(other => {
    if (!booked.has(other.id) || cutoff(other) <= cutoff(row.task) || dueSoon(other, input.now)) return false;
    const trial = deadlines(input, days, fixed.filter(b => b.taskId !== other.id));
    const moved = trial.find(d => d.task === other);
    if (moved && moved.must > 0) return false;
    const revised = trial.find(d => d.task === row.task);
    return revised && revised.summary.shortageMinutes < row.summary.shortageMinutes;
  });
}

function splittingHelps(plan: Placement, row: Deadline, action: ActionWork) {
  const { today, future } = plan.days;
  const request = { task: row.task, action: { ...action, splittable: true },
    budget: action.minutes, must: row.must > 0, harder: false };
  return [today, ...future].some(day => selectBlock(plan.input, day, day === today ? plan.fixed : [], request));
}

export function outlooksFor(plan: Placement, held: DayDecision["held"]): Outlook[] {
  const breakdown = new Set(held.filter(h => h.why === "needs_breakdown").map(h => h.actionId));
  return plan.due.map(row => {
    const { summary, task } = row;
    const todayMinutes = spent(plan.blocks.filter(b => b.taskId === task.id)).total;
    const blocked = task.actions.find(a => breakdown.has(a.id));
    const shortageMinutes = Math.max(summary.shortageMinutes, blocked?.minutes ?? 0);
    const remedies: Remedy[] = [];
    if (shortageMinutes > 0 && summary.outlook !== "overdue") {
      if (preparationHelps(plan, row, blocked, shortageMinutes)) remedies.push("prep");
      if ((blocked?.minutes ?? 0) < shortageMinutes && movingHelps(plan, row)) remedies.push("move");
      if (blocked && blocked.minutes > summary.shortageMinutes && splittingHelps(plan, row, blocked)) remedies.push("split");
    }
    const outlook = blocked ? "short" : summary.outlook;
    if (shortageMinutes > 0 || outlook === "overdue") remedies.push("ask");
    return { ...summary, outlook, todayMinutes, shortageMinutes, remedies };
  });
}
