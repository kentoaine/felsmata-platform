import { MINUTE, planDayStart } from "../time.js";
import { planningDays, workFrom, type PlanningDays } from "./bands.js";
import { duration, spent } from "./budget.js";
import type { Deadline } from "./deadlines.js";
import { orderedTask } from "./dependencies.js";
import { milestonesFor } from "./milestones.js";
import { nextFor } from "./next.js";
import { outlooksFor } from "./outlooks.js";
import { heldActions, placeDay } from "./placement.js";
import type { DayDecision, EngineInput, EngineTask, Placed } from "./types.js";

export function remainingTasks(tasks: EngineTask[], { blocks, conflicts }: Pick<DayDecision, "blocks" | "conflicts">) {
  const booked = new Map<string, number>();
  for (const b of blocks) booked.set(b.actionId, (booked.get(b.actionId) ?? 0) + duration(b));
  const held = new Set(conflicts.map(c => c.actionId));
  return tasks.flatMap(task => {
    if (task.actions.some(a => held.has(a.id))) {
      if (!task.actions.some(a => a.after)) return [];
      for (const action of orderedTask(task).actions) {
        if (action.after?.some(id => held.has(id))) held.add(action.id);
      }
    }
    const done = new Set(task.actions.filter(a => (booked.get(a.id) ?? 0) >= a.minutes).map(a => a.id));
    const actions = task.actions.flatMap(a => {
      const minutes = a.minutes - (booked.get(a.id) ?? 0);
      if (minutes <= 0 || held.has(a.id)) return [];
      return [{ ...a, minutes, ...(minutes < a.minutes ? { continued: true } : {}),
        ...(a.after ? { after: a.after.filter(id => !done.has(id)) } : {}) }];
    });
    return actions.length ? [{ ...task, actions }] : [];
  });
}

function allocation(input: EngineInput, days: PlanningDays) {
  const { decision, due } = decide(input, days);
  const result = project(input, days, decision);
  if (days.today.capacity.source !== "legacy") {
    const placed = new Map<string, number>();
    for (const { blocks } of [result.decision, ...result.futureDecisions]) {
      for (const b of blocks) placed.set(b.taskId, (placed.get(b.taskId) ?? 0) + duration(b));
    }
    for (const row of result.decision.outlooks) {
      if (row.outlook === "unknown") continue;
      const left = row.remainingMinutes - (placed.get(row.taskId) ?? 0);
      if (left <= row.shortageMinutes) continue;
      row.shortageMinutes = left;
      if (row.outlook !== "overdue") row.outlook = "short";
    }
  }
  return { ...result, due, days };
}

const usesWidth = (row: Deadline) => row.advance > row.must || row.pace === "flexible";

export function forwardPlan(input: EngineInput, days: PlanningDays) {
  const preferred = allocation(input, days);
  if (days.today.capacity.source === "legacy" || !days.future.length
    || (!preferred.advanced && !preferred.due.some(usesWidth))) return { ...preferred, expectedDecision: preferred.decision };
  const expected = allocation(input, { ...days, future: days.future.map(d => ({ ...d, conservative: d.limits })) });
  const noShortage = [expected, preferred].every(plan => plan.decision.outlooks.every(o => o.outlook !== "short"));
  return { ...(noShortage ? preferred : expected), expectedDecision: expected.decision };
}

export function projectWork(input: EngineInput) {
  const { days, due, decision, expectedDecision, futureDecisions, forecast } = forwardPlan(input, planningDays(input));
  decision.milestones = milestonesFor(input, days, { decision, futureDecisions });
  const canAdvance = new Set(due.filter(d => !d.summary.shortageMinutes).map(d => d.task.id));
  const free = days.today.free.reduce((sum, w) => sum + Math.max(0, w.end - Math.max(workFrom(input), w.start)), 0);
  return { decision, expectedDecision, futureDecisions, forecast, today: days.today, canAdvance, freeToday: Math.floor(free / MINUTE) };
}

export function project(input: EngineInput, days: PlanningDays, decision: DayDecision) {
  let advanced = false;
  function forecast(index: number, work: Pick<EngineInput, "tasks" | "agreed" | "times">): DayDecision {
    const window = input.days[index + 1];
    const today = days.future[index];
    if (!window || !today) throw new RangeError("見通しの範囲外です");
    const future = days.future.slice(index + 1);
    const date = window.date;
    const result = decide({
      ...work, date, timeZone: input.timeZone, now: planDayStart(date, input.timeZone), days: input.days.slice(index + 1),
      declined: input.declined, places: input.places, ease: {}, horizonComplete: input.horizonComplete,
      doneMinutesToday: 0, doneHeavyMinutesToday: { cognitive: 0, physical: 0 },
    }, { today, future, hopeful: days.hopeful.slice(index + 1) });
    if (result.due.some(usesWidth)) advanced = true;
    return result.decision;
  }
  const futureDecisions: DayDecision[] = [];
  let tasks = remainingTasks(input.tasks, decision);
  for (const [i, day] of input.days.slice(1).entries()) {
    if (i > 0 && !tasks.length) break;
    const later = forecast(i, { tasks, agreed: day.agreed ?? [], times: day.times ?? {} });
    futureDecisions.push(later);
    tasks = remainingTasks(tasks, later);
  }
  return { decision, forecast, futureDecisions, advanced };
}

function decide(input: EngineInput, days: PlanningDays) {
  let lighterThan: Placed | undefined;
  if (input.ease.lighterUntil !== undefined && input.ease.lighterUntil > input.now) {
    const ease = { ...input.ease };
    delete ease.lighterUntil;
    const reference = nextFor(placeDay({ ...input, ease }, days));
    if ("block" in reference) lighterThan = reference.block;
  }
  const plan = placeDay(input, days, lighterThan);
  const { blocks, conflicts } = plan;
  const held = heldActions(plan);
  const decision: DayDecision = {
    blocks, next: nextFor(plan), bands: days.today.bands, capacity: days.today.capacity, milestones: [], alternatives: [],
    restKnown: !days.today.capacity.missing.includes("sleep"),
    outlooks: outlooksFor(plan, held), held, conflicts, limitMinutes: Math.floor(days.today.limits.total),
    usedMinutes: input.doneMinutesToday + spent(blocks),
  };
  return { decision, due: plan.due };
}
