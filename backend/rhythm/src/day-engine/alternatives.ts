import type { ActionWork } from "../action-work.js";
import { model } from "../capacity/model.js";
import { addDays, calendarDaysBetween, localDate, planDayStart } from "../time.js";
import { addWork, emptyMinutes, limitsFor } from "./budget.js";
import { placeSteps } from "./changes.js";
import { cutoff } from "./deadlines.js";
import { projectWork } from "./decide.js";
import { evaluateChange, shortage } from "./trial.js";
import type { Alternative, DayDecision, EngineInput, EngineTask, PlanChange } from "./types.js";

type Candidate = Exclude<PlanChange, { kind: "decline" }>;
const MAX_SCOPE_TRIALS = 128;

function* combinations(actions: ActionWork[], count: number, need: number, from = 0): Generator<string[]> {
  if (!count) {
    if (need <= 0) yield [];
    return;
  }
  for (let i = from; i <= actions.length - count; i++) {
    const action = actions[i];
    if (!action || action.minutes * count < need) break;
    for (const rest of combinations(actions, count - 1, need - action.minutes, i + 1)) yield [action.id, ...rest];
  }
}

function* scopes(input: EngineInput, task: EngineTask, decision: DayDecision) {
  const fixed = new Set([input.agreed, ...input.days.slice(1).map(d => d.agreed ?? [])].flat().map(a => a.actionId));
  const optional = task.actions.filter(a => a.skippable && !fixed.has(a.id));
  if (!optional.length) return;
  const blocked = new Set(decision.held.filter(h => h.taskId === task.id && h.why === "needs_breakdown").map(h => h.actionId));
  if (optional.filter(a => blocked.has(a.id)).length < blocked.size) return;
  const work = emptyMinutes(), available = emptyMinutes();
  const completed = { total: input.doneMinutesToday, ...input.doneHeavyMinutesToday };
  for (const action of task.actions) if (!blocked.has(action.id)) addWork(work, action, action.minutes, false);
  for (const [i, window] of input.days.entries()) {
    if (window.dayStart >= cutoff(task)) break;
    const limits = limitsFor(window);
    for (const axis of ["total", "cognitive", "physical"] as const) {
      available[axis] += Math.max(0, limits[axis] - (i ? 0 : completed[axis]));
    }
  }
  const need = Math.ceil(Math.max(...(["total", "cognitive", "physical"] as const)
    .map(axis => work[axis] - available[axis] / model.day.estimateFactor)));
  const rest = optional.filter(a => !blocked.has(a.id)).sort((a, b) => b.minutes - a.minutes);
  if (blocked.size && need <= 0) yield [...blocked];
  let removed = 0;
  for (const [i, action] of rest.entries()) {
    removed += action.minutes;
    if (removed < need) continue;
    for (const ids of combinations(rest, i + 1, need)) {
      yield optional.filter(a => blocked.has(a.id) || ids.includes(a.id)).map(a => a.id);
    }
  }
}

function proposals(input: EngineInput, before: ReturnType<typeof projectWork>): Alternative[] {
  const { decision } = before;
  const options: Alternative[] = [];
  const tomorrow = planDayStart(addDays(input.date, 1), input.timeZone);
  for (const row of decision.outlooks) {
    if (row.outlook !== "short" && row.outlook !== "overdue") continue;
    const { taskId, dueAt } = row;
    const task = input.tasks.find(t => t.id === taskId);
    if (!task) continue;
    const missing = shortage(before, taskId);
    const offer = (change: Candidate, partial = false) => {
      const { resolves, shortageAfter, violations } = evaluateChange(input, before, change);
      if (violations.length || (!resolves && (!partial || shortageAfter >= missing))) return false;
      options.push({ ...change, resolves, shortageAfter });
      return true;
    };
    if (row.outlook === "short") {
      const spare = Math.min(decision.limitMinutes - decision.usedMinutes, Math.min(before.freeToday, row.remainingMinutes) - row.todayMinutes);
      if (cutoff(task) > tomorrow && before.canAdvance.has(taskId)
        && !decision.held.some(h => h.taskId === taskId && h.why === "needs_breakdown")) {
        for (let minutesToday = 1; minutesToday <= spare; minutesToday++) {
          if (offer({ taskId, kind: "earlier", minutesToday })) break;
        }
      }
      if (task.actions.some(a => !a.splittable)) offer({ taskId, kind: "split" }, true);
      if (input.days.length > 1) offer({ taskId, kind: "move" }, true);
      let trials = 0;
      for (const dropIds of scopes(input, task, decision)) {
        if (offer({ taskId, kind: "scope", dropIds }) || ++trials >= MAX_SCOPE_TRIALS) break;
      }
      for (const { kind, minutes } of placeSteps(input, task)) {
        if (minutes <= spare && offer({ taskId, kind: "place", toPlace: kind, minutesToday: minutes }, true)) break;
      }
      if (task.actions.some(a => a.aiAssist === "prep")) offer({ taskId, kind: "prep" }, true);
    }
    const date = localDate(dueAt, input.timeZone);
    const last = calendarDaysBetween(date, input.days.at(-1)?.date ?? input.date) + 1;
    for (let extendDays = Math.max(1, calendarDaysBetween(date, input.date)); extendDays <= last; extendDays++) {
      if (offer({ taskId, kind: "deadline", extendDays })) break;
    }
    if (task.teamLinked) offer({ taskId, kind: "team" });
  }
  return options;
}

export function alternatives(input: EngineInput): Alternative[] {
  return proposals(input, projectWork(input));
}

export function projectSchedule(input: EngineInput) {
  const projection = projectWork(input);
  projection.decision.alternatives = proposals(input, projection);
  const { decision, futureDecisions, forecast } = projection;
  return { decision, futureDecisions, forecast };
}

export function decideDay(input: EngineInput): DayDecision {
  return projectSchedule(input).decision;
}
