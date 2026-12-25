import type { ActionWork } from "../action-work.js";
import { calendarDaysBetween, planDateFor, planDayStart } from "../time.js";
import type { PlanningDays } from "./bands.js";
import { duration, remainingBudget, roomForAction, spent } from "./budget.js";
import { selectBlock } from "./choice.js";
import { cutoff } from "./deadlines.js";
import { orderedTask, prerequisites } from "./dependencies.js";
import type { EngineInput, EngineTask, Milestone, Placed, Projection } from "./types.js";

function calendar(input: EngineInput, days: PlanningDays, projection: Projection) {
  const decisions = [projection.decision, ...projection.futureDecisions];
  const dated = new Set(input.tasks.filter(t => t.dueAt !== null).map(t => t.id));
  return [days.today, ...days.future].map((day, i) => {
    const window = input.days[i];
    if (!window) throw new RangeError("見通しの範囲外です");
    const context = i === 0 ? input : {
      ...input, now: planDayStart(window.date, input.timeZone), ease: {}, times: window.times ?? {},
      doneMinutesToday: 0, doneHeavyMinutesToday: { cognitive: 0, physical: 0 },
    };
    const blocks = decisions[i]?.blocks.filter(b => b.agreed || dated.has(b.taskId)) ?? [];
    return { day, context, blocks };
  }).reverse();
}

type Calendar = ReturnType<typeof calendar>;

const finish = (parts: Placed[]) => Math.max(...parts.map(b => b.end));

function lastReservation(calendar: Calendar, task: EngineTask, action: ActionWork, until: number, original: Placed[]) {
  const fixed = original.filter(b => b.agreed);
  let left = action.minutes - spent(fixed);
  if (!left) return original;
  const notBefore = Math.max(task.notBefore ?? -Infinity, ...fixed.map(b => b.end));
  const draft = calendar.map(slot => ({
    ...slot, blocks: slot.blocks.filter(b => b.actionId !== action.id || b.agreed),
  }));
  const reserved = [...fixed];
  for (const { day, context, blocks } of draft) {
    if (day.windDown <= notBefore || !day.free.some(w => w.start < until)) continue;
    while (left > 0) {
      const room = remainingBudget(context, day.limits, blocks);
      const budget = Math.min(left, roomForAction(room, action));
      if (budget <= 0) break;
      const piece = selectBlock(context, day, blocks, {
        task: { ...task, notBefore }, action: { ...action, minutes: left }, budget,
        must: true, harder: false, latestFit: true, until,
      });
      if (!piece) break;
      reserved.push(piece);
      blocks.push(piece);
      blocks.sort((a, b) => a.start - b.start);
      left -= duration(piece);
      until = piece.start;
    }
    if (!left) break;
  }
  if (spent(original) > spent(reserved) || (spent(original) === spent(reserved) && finish(original) > finish(reserved))) return original;
  for (const [i, slot] of calendar.entries()) slot.blocks = draft[i]?.blocks ?? slot.blocks;
  return reserved;
}

export function milestonesFor(input: EngineInput, days: PlanningDays, projection: Projection): Milestone[] {
  const dated = input.tasks.filter(t => t.dueAt !== null && (t.horizonComplete ?? input.horizonComplete));
  if (!dated.some(t => t.actions.some(a => a.goalId))) return [];
  const slots = calendar(input, days, projection);
  const byAction = new Map<string, Placed[]>();
  for (const { blocks } of slots) {
    for (const block of blocks) {
      const parts = byAction.get(block.actionId) ?? [];
      parts.push(block);
      byAction.set(block.actionId, parts);
    }
  }
  const date = (end: number) => planDateFor(new Date(end - 1).toISOString(), input.timeZone);
  const latest = new Map<string, string>();
  const planned = new Map<string, string>();
  const bounds = new Map<string, number>();
  dated.sort((a, b) => cutoff(a) - cutoff(b) || a.id.localeCompare(b.id));
  for (const source of [...dated].reverse()) {
    const task = orderedTask(source);
    for (const [i, action] of [...task.actions.entries()].reverse()) {
      const original = byAction.get(action.id) ?? [];
      if (spent(original) === action.minutes) planned.set(action.id, date(finish(original)));
      const prior = prerequisites(task.actions, i);
      const notBefore = Math.max(task.notBefore ?? -Infinity, ...prior.flatMap(id => byAction.get(id)?.map(b => b.end) ?? []));
      const until = Math.min(bounds.get(action.id) ?? Infinity, cutoff(task));
      const reserved = lastReservation(slots, { ...task, notBefore }, action, until, original);
      const end = reserved.length ? finish(reserved) : Math.min(until, input.now + 1);
      latest.set(action.id, date(end));
      const start = spent(reserved) < action.minutes ? input.now : Math.min(...reserved.map(b => b.start));
      for (const id of prior) bounds.set(id, Math.min(start, bounds.get(id) ?? Infinity));
    }
  }
  return dated.flatMap(task => {
    const goals = new Set(task.actions.map(a => a.goalId).filter(id => id !== null));
    return [...goals].map(goalId => {
      const ids = task.actions.filter(a => a.goalId === goalId).map(a => a.id);
      const plannedDay = ids.every(id => planned.has(id)) ? ids.map(id => planned.get(id)).sort().at(-1) ?? null : null;
      const latestDay = ids.map(id => latest.get(id)).sort().at(-1) ?? input.date;
      const slackDays = plannedDay ? calendarDaysBetween(plannedDay, latestDay) : 0;
      return { taskId: task.id, goalId, plannedDay, latestDay, slackDays };
    });
  });
}
