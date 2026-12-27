import type { ActionWork } from "../action-work.js";
import { model } from "../capacity/model.js";
import { ceilTo, MINUTE } from "../time.js";
import { workFrom, type PlanningDays } from "./bands.js";
import { addWork, emptyMinutes, type Minutes } from "./budget.js";
import { freeAtPlace } from "./choice.js";
import { cutoff } from "./deadlines.js";
import { minimumPiece } from "./piece.js";
import type { DayDecision, EngineInput, EngineTask } from "./types.js";

const axes = ["total", "cognitive", "physical"] as const;

function requiredReduction(input: EngineInput, task: EngineTask, decision: DayDecision, blocked: Set<string>, days: PlanningDays) {
  const work = emptyMinutes(), available = emptyMinutes();
  for (const action of task.actions) if (!blocked.has(action.id)) addWork(work, action, action.minutes, false);
  const completed = { total: input.doneMinutesToday, ...input.doneHeavyMinutesToday };
  const { today, future } = days;
  const start = Math.min(workFrom(input), ...decision.blocks.filter(b => b.taskId === task.id && b.agreed).map(b => b.start));
  const from = Math.max(start, task.notBefore ?? -Infinity);
  const until = cutoff(task);
  for (const [i, day] of [today, ...future].entries()) {
    const free = day.free.reduce((sum, w) => sum + Math.max(0, Math.min(until, w.end) - Math.max(from, w.start)) / MINUTE, 0);
    const total = Math.min(free, Math.max(0, day.limits.total - (i ? 0 : completed.total)));
    for (const axis of axes) {
      available[axis] += Math.min(total, Math.max(0, day.limits[axis] - (i ? 0 : completed[axis])));
    }
  }
  const competing = decision.outlooks.some(o => o.taskId !== task.id && o.shortageMinutes > 0);
  const factor = competing ? 1 : model.day.estimateFactor;
  for (const axis of axes) work[axis] = Math.max(0, Math.ceil(work[axis] - available[axis] / factor));
  return work;
}

function canReach(actions: ActionWork[], start: number, count: number, need: Minutes) {
  const left = { total: count, cognitive: count, physical: count };
  const best = emptyMinutes();
  let both = 0;
  for (const action of actions.slice(start)) {
    if (left.total > 0) {
      best.total += action.minutes;
      left.total--;
    }
    for (const axis of ["cognitive", "physical"] as const) {
      if (left[axis] && action.demand[axis] === 3) {
        best[axis] += action.minutes;
        left[axis]--;
      }
    }
    if (action.demand.cognitive === 3 && action.demand.physical === 3) both += action.minutes;
  }
  return axes.every(axis => best[axis] >= need[axis]) && best.total + both >= need.cognitive + need.physical;
}

function* combinations(actions: ActionWork[], count: number, need: Minutes, from = 0): Generator<string[]> {
  if (!count) {
    if (axes.every(axis => need[axis] <= 0)) yield [];
    return;
  }
  for (let i = from; i <= actions.length - count; i++) {
    const action = actions[i];
    if (!action || !canReach(actions, i, count, need)) break;
    const left = { ...need };
    addWork(left, action, -action.minutes, false);
    for (const rest of combinations(actions, count - 1, left, i + 1)) yield [action.id, ...rest];
  }
}

export function* scopes(input: EngineInput, task: EngineTask, decision: DayDecision, days: PlanningDays) {
  const fixed = new Set([input.agreed, ...input.days.slice(1).map(d => d.agreed ?? [])].flat().map(a => a.actionId));
  const optional = task.actions.filter(a => a.skippable && !fixed.has(a.id));
  if (!optional.length) return;
  const blocked = new Set(decision.held.filter(h => h.taskId === task.id && h.why === "needs_breakdown").map(h => h.actionId));
  const from = Math.max(workFrom(input), task.notBefore ?? -Infinity);
  const until = cutoff(task);
  for (const action of task.actions) {
    const start = input.declined.reduce((s, d) => d.actionId === action.id ? Math.max(s, d.until) : s, from);
    if (start >= until) blocked.add(action.id);
    if (!action.place || !input.places?.length || fixed.has(action.id)) continue;
    const minimum = minimumPiece(action) * MINUTE;
    const possible = [days.today, ...days.future].some(day => freeAtPlace(input, day, action).some(w =>
      ceilTo(Math.max(w.start, start), 5) + minimum <= Math.min(w.end, until)));
    if (!possible) blocked.add(action.id);
  }
  if (optional.filter(a => blocked.has(a.id)).length < blocked.size) return;
  const need = requiredReduction(input, task, decision, blocked, days);
  const rest = optional.filter(a => !blocked.has(a.id)).sort((a, b) => b.minutes - a.minutes);
  for (let count = blocked.size ? 0 : 1; count <= rest.length; count++) {
    for (const ids of combinations(rest, count, need)) {
      yield optional.filter(a => blocked.has(a.id) || ids.includes(a.id)).map(a => a.id);
    }
  }
}
