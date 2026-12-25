import { addDays, calendarDaysBetween, localDate, planDayStart } from "../time.js";
import { addWork, emptyMinutes, remainingBudget, spent } from "./budget.js";
import { placeSteps } from "./changes.js";
import { selectBlock } from "./choice.js";
import { cutoff } from "./deadlines.js";
import { projectWork } from "./decide.js";
import { scopes } from "./scope.js";
import { evaluateChange } from "./trial.js";
import type { Alternative, DayDecision, EngineInput, EngineTask, Outlook, PlanChange } from "./types.js";
import { shortage } from "./verification-projection.js";

const MAX_REPLANS = 448;
type Candidate = Exclude<PlanChange, { kind: "decline" }>;

interface TestedChange {
  actionId?: string;
  dueAt: number;
  shortageMinutes: number;
}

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

function* candidates(input: EngineInput, before: ReturnType<typeof projectWork>, task: EngineTask,
  row: Outlook): Generator<Candidate, void, boolean> {
  const { decision } = before;
  const { taskId, dueAt } = row;
  if (row.outlook === "short") {
    const spare = Math.min(decision.limitMinutes - decision.usedMinutes, Math.min(before.freeToday, row.remainingMinutes) - row.todayMinutes);
    const tomorrow = planDayStart(addDays(input.date, 1), input.timeZone);
    if (spare > 0 && cutoff(task) > tomorrow && before.canAdvance.has(taskId)
      && !decision.held.some(h => h.taskId === taskId && h.why === "needs_breakdown")) {
      const room = Math.min(spare, advanceRoom(input, before, task));
      for (let minutesToday = 1; minutesToday <= room; minutesToday++) {
        if (yield { taskId, kind: "earlier", minutesToday }) break;
      }
    }
    if (task.actions.some(a => !a.splittable)) yield { taskId, kind: "split" };
    if (input.days.length > 1) yield { taskId, kind: "move" };
    for (const dropIds of scopes(input, task, decision, before.calendar)) {
      if (yield { taskId, kind: "scope", dropIds }) break;
    }
    const tried = new Set<string>();
    for (const { kind, minutes } of placeSteps(input, task)) {
      const key = kind + "/" + String(minutes);
      if (tried.has(key) || minutes > spare) continue;
      tried.add(key);
      if (yield { taskId, kind: "place", toPlace: kind, minutesToday: minutes }) break;
    }
    if (task.actions.some(a => a.aiAssist === "prep")) yield { taskId, kind: "prep" };
  }
  const date = localDate(dueAt, input.timeZone);
  const last = calendarDaysBetween(date, input.days.at(-1)?.date ?? input.date) + 1;
  for (let extendDays = Math.max(1, calendarDaysBetween(date, input.date)); extendDays <= last; extendDays++) {
    if (yield { taskId, kind: "deadline", extendDays }) break;
  }
  if (task.teamLinked) yield { taskId, kind: "team" };
}

function proposals(input: EngineInput, before: ReturnType<typeof projectWork>) {
  const { decision } = before;
  const options: Alternative[] = [];
  const tested = new Map<Alternative, TestedChange>();
  const outlooks = new Map(decision.outlooks.map(o => [o.taskId, o]));
  const pending = input.tasks.flatMap(task => {
    const row = outlooks.get(task.id);
    return row && (row.outlook === "short" || row.outlook === "overdue") ? [{ task, row }] : [];
  }).sort((a, b) => a.row.dueAt - b.row.dueAt);
  let attempts = before.replans;
  const take = () => ++attempts <= MAX_REPLANS;
  for (const [i, { task, row }] of pending.entries()) {
    const missing = shortage(before, task.id);
    const choices = candidates(input, before, task, row);
    let step = choices.next();
    while (!step.done) {
      const change = step.value;
      const partial = change.kind === "split" || change.kind === "move" || change.kind === "place" || change.kind === "prep";
      const trial = evaluateChange(input, before, change, { take, improveOn: partial ? missing : 0 });
      if (attempts > MAX_REPLANS) {
        decision.incompleteAlternativeTaskIds = pending.slice(i).map(p => p.task.id);
        return { options, tested };
      }
      if (trial) {
        const option = { ...change, resolves: trial.resolves, shortageAfter: trial.shortageAfter };
        options.push(option);
        const after = trial.decision.outlooks.find(o => o.taskId === task.id);
        if (after) tested.set(option, { actionId: trial.actionId, dueAt: after.dueAt, shortageMinutes: after.shortageMinutes });
      }
      step = choices.next(!!trial);
    }
  }
  return { options, tested };
}

export function alternatives(input: EngineInput): Alternative[] {
  return proposals(input, projectWork(input)).options;
}

export function projectSchedule(input: EngineInput) {
  const projection = projectWork(input);
  const { options, tested } = proposals(input, projection);
  projection.decision.alternatives = options;
  const { decision, futureDecisions, forecast } = projection;
  return { decision, futureDecisions, forecast, tested };
}

export function decideDay(input: EngineInput): DayDecision {
  return projectSchedule(input).decision;
}
