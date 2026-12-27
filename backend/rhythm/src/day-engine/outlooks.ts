import type { ActionWork } from "../action-work.js";
import { selectBlock } from "./choice.js";
import { spent } from "./budget.js";
import { cutoff, dueSoon, type Deadline } from "./deadlines.js";
import { legacyPreparationTrial, SMALLEST_PIECE } from "./piece.js";
import { placeDay, type Placement } from "./placement.js";
import type { DayDecision, Outlook, Remedy } from "./types.js";

/** 締切までの空きの不足と、今日の分を余力の都合で置けなかった不足の、大きいほう。 */
function shortageOf({ blocks, fixed }: Placement, { task, must, summary }: Deadline) {
  if (summary.outlook === "unknown" || summary.outlook === "overdue") return summary.shortageMinutes;
  const reserved = spent(fixed.filter(b => b.taskId === task.id));
  const placed = spent(blocks.filter(b => b.taskId === task.id)) - reserved;
  const left = summary.remainingMinutes - reserved;
  const missed = Math.ceil(Math.min(must, left) - placed);
  return missed >= Math.min(SMALLEST_PIECE, left) ? Math.max(summary.shortageMinutes, missed) : summary.shortageMinutes;
}

function preparationHelps(plan: Placement, row: Deadline, blocked: ActionWork | undefined, shortage: number) {
  const { input, fixed, days } = plan;
  const actions = row.task.actions.map(a => {
    if (a.aiAssist !== "prep" || a.minutes <= 5 || fixed.some(b => b.actionId === a.id)) return a;
    return legacyPreparationTrial(a);
  });
  if (!actions.some((a, i) => a !== row.task.actions[i])) return false;
  const tasks = input.tasks.map(t => t === row.task ? { ...t, actions } : t);
  const trial = placeDay({ ...input, tasks }, days);
  const revised = trial.due.find(d => d.task.id === row.task.id);
  const stillBlocked = actions.find(a => a.id === blocked?.id);
  return revised && Math.max(shortageOf(trial, revised), stillBlocked?.minutes ?? 0) < shortage;
}

function movingHelps(plan: Placement, row: Deadline, shortage: number) {
  const { input, fixed, days } = plan;
  const booked = new Set(fixed.map(b => b.taskId));
  return input.tasks.some(other => {
    if (!booked.has(other.id) || cutoff(other) <= cutoff(row.task) || dueSoon(other, input.now)) return false;
    const agreed = input.agreed.filter(a => !other.actions.some(b => b.id === a.actionId));
    const trial = placeDay({ ...input, agreed }, days);
    const moved = trial.due.find(d => d.task === other);
    if (moved && moved.must > 0) return false;
    const revised = trial.due.find(d => d.task === row.task);
    return revised && shortageOf(trial, revised) < shortage;
  });
}

function splittingHelps(plan: Placement, row: Deadline, action: ActionWork) {
  const { today, hopeful } = plan.days;
  const request = { task: row.task, action: { ...action, splittable: true },
    budget: action.minutes, must: row.must > 0, harder: false };
  return [today, ...hopeful].some(day => selectBlock(plan.input, day, day === today ? plan.fixed : [], request));
}

export function outlooksFor(plan: Placement, held: DayDecision["held"], includeRemedies: boolean): Outlook[] {
  const breakdown = new Set(held.filter(h => h.why === "needs_breakdown").map(h => h.actionId));
  return plan.due.map(row => {
    const { summary, task } = row;
    const todayMinutes = spent(plan.blocks.filter(b => b.taskId === task.id));
    const blocked = task.actions.find(a => breakdown.has(a.id));
    const shortage = shortageOf(plan, row);
    const shortageMinutes = Math.max(shortage, blocked?.minutes ?? 0);
    const remedies: Remedy[] = [];
    if (includeRemedies && plan.days.today.capacity.source === "legacy" && shortageMinutes > 0 && summary.outlook !== "overdue") {
      if (preparationHelps(plan, row, blocked, shortageMinutes)) remedies.push("prep");
      if ((blocked?.minutes ?? 0) < shortageMinutes && movingHelps(plan, row, shortage)) remedies.push("move");
      if (blocked && blocked.minutes > summary.shortageMinutes && splittingHelps(plan, row, blocked)) remedies.push("split");
    }
    const outlook = blocked || shortage > summary.shortageMinutes ? "short" : summary.outlook;
    if (shortageMinutes > 0 || outlook === "overdue") remedies.push("ask");
    return { ...summary, outlook, todayMinutes, shortageMinutes, remedies };
  });
}
