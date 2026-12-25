import { addDays, calendarDaysBetween, localDate, planDayStart } from "../time.js";
import { addWork, emptyMinutes, remainingBudget, spent } from "./budget.js";
import { placeSteps } from "./changes.js";
import { selectBlock } from "./choice.js";
import { cutoff } from "./deadlines.js";
import { projectWork } from "./decide.js";
import { scopes } from "./scope.js";
import { evaluateChange, shortage } from "./trial.js";
import type { Alternative, DayDecision, EngineInput, EngineTask, PlanChange } from "./types.js";

type Candidate = Exclude<PlanChange, { kind: "decline" }>;
const MAX_SCOPE_TRIALS = 128;

function advanceRoom(input: EngineInput, { today, decision }: ReturnType<typeof projectWork>, task: EngineTask) {
  const left = remainingBudget(input, today.limits, decision.blocks);
  const possible = emptyMinutes();
  for (const action of task.actions) {
    const minutes = action.minutes - spent(decision.blocks.filter(b => b.actionId === action.id));
    if (minutes <= 0) continue;
    const slot = selectBlock(input, today, [], {
      task, action: { ...action, minutes }, budget: minutes, must: false, harder: false, firstFit: true,
    });
    if (slot) addWork(possible, action, minutes, today.capacity.source === "legacy");
  }
  return Math.min(possible.total, possible.total - possible.cognitive + left.cognitive, possible.total - possible.physical + left.physical);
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
      if (spare > 0 && cutoff(task) > tomorrow && before.canAdvance.has(taskId)
        && !decision.held.some(h => h.taskId === taskId && h.why === "needs_breakdown")) {
        const room = Math.min(spare, advanceRoom(input, before, task));
        for (let minutesToday = 1; minutesToday <= room; minutesToday++) {
          if (offer({ taskId, kind: "earlier", minutesToday })) break;
        }
      }
      if (task.actions.some(a => !a.splittable)) offer({ taskId, kind: "split" }, true);
      if (input.days.length > 1) offer({ taskId, kind: "move" }, true);
      let trials = 0;
      for (const dropIds of scopes(input, task, decision)) {
        if (offer({ taskId, kind: "scope", dropIds }) || ++trials >= MAX_SCOPE_TRIALS) break;
      }
      const tried = new Set<string>();
      for (const { kind, minutes } of placeSteps(input, task)) {
        const key = kind + "/" + String(minutes);
        if (tried.has(key)) continue;
        tried.add(key);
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
