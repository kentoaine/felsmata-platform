import { MINUTE } from "../time.js";
import { planningDays, workFrom, type PlanningDays } from "./bands.js";
import { duration, spent } from "./budget.js";
import { cutoff } from "./deadlines.js";
import { orderedTask } from "./dependencies.js";
import { milestonesFor } from "./milestones.js";
import { nextFor } from "./next.js";
import { outlooksFor } from "./outlooks.js";
import { heldActions, placeDay } from "./placement.js";
import { setStartDays } from "./start-by.js";
import { movement, unchangedRemainder, type StartDelay } from "./stability.js";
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

type Purpose = "plan" | "search";

function allocation(input: EngineInput, days: PlanningDays, purpose: Purpose, today = decide(input, days, purpose), delay?: StartDelay) {
  const { decision, due } = today;
  const result = project(input, days, decision, purpose, delay);
  if (purpose === "plan") {
    for (let i = 1; i < input.days.length; i++) {
      const previous = input.days[i]?.previous;
      if (previous) decision.movedTentativeBlocks += result.futureDecisions[i - 1]?.movedTentativeBlocks ?? previous.length;
    }
  }
  const placed = new Map<string, number>();
  for (const { blocks } of [decision, ...result.futureDecisions]) {
    for (const b of blocks) placed.set(b.taskId, (placed.get(b.taskId) ?? 0) + duration(b));
  }
  for (const row of decision.outlooks) {
    if (row.outlook === "unknown") continue;
    const left = row.remainingMinutes - (placed.get(row.taskId) ?? 0);
    if (left <= row.shortageMinutes) continue;
    row.shortageMinutes = left;
    if (row.outlook !== "overdue") row.outlook = "short";
    if (days.today.capacity.source === "legacy" && !row.remedies.length) row.remedies.push("ask");
  }
  return { ...result, due, days };
}

type ForwardPlan = ReturnType<typeof allocation> & { expectedDecision: DayDecision };
interface Goal { taskId: string; improveOn: number }

export function forwardPlan(input: EngineInput, days: PlanningDays, purpose?: Purpose, delay?: StartDelay): ForwardPlan;
export function forwardPlan(input: EngineInput, days: PlanningDays, purpose: "search", goal: Goal): ForwardPlan | undefined;
export function forwardPlan(input: EngineInput, days: PlanningDays, purpose: Purpose = "plan", search?: Goal | StartDelay) {
  const useWidth = days.today.capacity.source !== "legacy" && days.future.some(day =>
    day.limits.total !== day.conservative.total || day.limits.cognitive !== day.conservative.cognitive
    || day.limits.physical !== day.conservative.physical);
  const calendar = useWidth ? { ...days, future: days.future.map(d => ({ ...d, conservative: d.limits })) } : days;
  const today = decide(input, calendar, purpose);
  if (search && "taskId" in search) {
    const row = today.decision.outlooks.find(o => o.taskId === search.taskId);
    if (row?.outlook === "short" && row.shortageMinutes > 0 && row.shortageMinutes >= search.improveOn) return;
  }
  const delay = search && "original" in search && !useWidth ? search : undefined;
  const expected = allocation(input, calendar, purpose, today, delay);
  const short = (plan: typeof expected) => plan.decision.outlooks.some(o => o.outlook === "short");
  if (!useWidth || short(expected)) return { ...expected, expectedDecision: expected.decision };
  const preferred = allocation(input, days, purpose);
  return { ...(short(preferred) ? expected : preferred), expectedDecision: expected.decision };
}

export function projectWork(input: EngineInput, purpose: "plan" | "trial" = "plan") {
  const calendar = planningDays(input);
  const { days, due, decision, expectedDecision, futureDecisions, forecast } = forwardPlan(input, calendar);
  if (purpose === "plan") setStartDays(input, calendar, { decision, futureDecisions }, replayDelay);
  const { milestones, reservations, replans } = purpose === "plan"
    ? milestonesFor(input, days, { decision, futureDecisions }, replayDelay)
    : { milestones: [], reservations: [], replans: 0 };
  decision.milestones = milestones;
  const canAdvance = new Set(due.filter(d => !d.summary.shortageMinutes).map(d => d.task.id));
  const free = days.today.free.reduce((sum, w) => sum + Math.max(0, w.end - Math.max(workFrom(input), w.start)), 0);
  return { decision, expectedDecision, futureDecisions, forecast, calendar, today: days.today, canAdvance,
    reservations, replans, freeToday: Math.floor(free / MINUTE) };
}

export function replayDelay(input: EngineInput, days: PlanningDays, delay?: StartDelay) {
  return forwardPlan(input, days, "search", delay);
}

export function project(input: EngineInput, days: PlanningDays, decision: DayDecision, purpose: Purpose = "plan", delay?: StartDelay) {
  type FutureWork = Pick<EngineInput, "tasks" | "agreed" | "times">;
  function futureInput(index: number, work: FutureWork) {
    const window = input.days[index + 1];
    const today = days.future[index];
    if (!window || !today) throw new RangeError("見通しの範囲外です");
    const future = days.future.slice(index + 1);
    const date = window.date;
    const source: EngineInput = {
      ...work, date, timeZone: input.timeZone, now: today.start, days: input.days.slice(index + 1),
      declined: input.declined, places: input.places, ease: {}, horizonComplete: input.horizonComplete, calendarChecked: input.calendarChecked,
      doneMinutesToday: 0, doneHeavyMinutesToday: { cognitive: 0, physical: 0 },
    };
    return { source, calendar: { today, future, hopeful: days.hopeful.slice(index + 1) } };
  }
  function forecast(index: number, work: FutureWork) {
    return projectWork(futureInput(index, work).source).decision;
  }
  const futureDecisions: DayDecision[] = [];
  let tasks = remainingTasks(input.tasks, decision);
  const lastAgreement = input.days.reduce((last, day, i) => day.agreed?.length ? i : last, 0);
  const trim = purpose === "search" && lastAgreement === 0;
  const remainder = delay && unchangedRemainder(delay);
  for (const [i, day] of input.days.slice(1).entries()) {
    if (i > 0 && i >= lastAgreement && !tasks.length) break;
    const start = days.future[i]?.start;
    if (trim && start !== undefined && tasks.every(task => cutoff(task) <= start)) break;
    const same = start !== undefined && remainder?.(i, futureDecisions.at(-1) ?? decision, start);
    if (same) {
      futureDecisions.push(...same);
      break;
    }
    const { source, calendar } = futureInput(i, { tasks, agreed: day.agreed ?? [], times: day.times ?? {} });
    const later = decide(source, calendar, purpose).decision;
    futureDecisions.push(later);
    tasks = remainingTasks(tasks, later);
  }
  return { decision, forecast, futureDecisions };
}

function decide(input: EngineInput, days: PlanningDays, purpose: Purpose) {
  let lighterThan: Placed | undefined;
  if (input.ease.lighterUntil !== undefined && input.ease.lighterUntil > input.now) {
    const ease = { ...input.ease };
    delete ease.lighterUntil;
    const reference = nextFor(placeDay({ ...input, ease }, days));
    if ("block" in reference) lighterThan = reference.block;
  }
  const previous = purpose === "plan" ? input.days[0]?.previous : undefined;
  const plan = placeDay(input, days, lighterThan, previous);
  const { blocks, conflicts } = plan;
  const held = heldActions(plan);
  const decision: DayDecision = {
    movedTentativeBlocks: previous?.length ? movement(previous, blocks).count : 0,
    blocks, next: nextFor(plan), bands: days.today.bands, capacity: days.today.capacity, milestones: [], alternatives: [], startBy: [],
    restKnown: !days.today.capacity.missing.includes("sleep"),
    outlooks: outlooksFor(plan, held, purpose === "plan"), held, conflicts, limitMinutes: Math.floor(days.today.limits.total),
    usedMinutes: input.doneMinutesToday + spent(blocks),
  };
  return { decision, due: plan.due };
}
