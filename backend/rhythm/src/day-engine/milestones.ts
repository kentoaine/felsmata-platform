import type { ActionWork } from "../action-work.js";
import { projectCapacity } from "../capacity/index.js";
import { addDays, calendarDaysBetween, localDate, planDateFor, planDayStart } from "../time.js";
import { planningDays, type PlanningDays } from "./bands.js";
import { duration, remainingBudget, roomForAction, spent } from "./budget.js";
import { extension } from "./changes.js";
import { selectBlock } from "./choice.js";
import { cutoff } from "./deadlines.js";
import { orderedTask, prerequisites } from "./dependencies.js";
import type { EngineInput, EngineTask, Milestone, Placed, Projection } from "./types.js";
import { displaced } from "./verification-projection.js";
import { restCheck } from "./verification-rest.js";

const MAX_MILESTONE_REPLANS = 16;
type Replay = (input: EngineInput, days: PlanningDays) => Projection;
type CheckDelay = (ids: string[], until: number) => boolean | undefined;

function calendar(input: EngineInput, days: PlanningDays, projection: Projection, dated: Set<string>) {
  const decisions = [projection.decision, ...projection.futureDecisions];
  return [days.today, ...days.future].map((day, i) => {
    const window = input.days[i];
    if (!window) throw new RangeError("見通しの範囲外です");
    const context = i === 0 ? input : {
      ...input, now: day.start, ease: {}, times: window.times ?? {},
      doneMinutesToday: 0, doneHeavyMinutesToday: { cognitive: 0, physical: 0 },
    };
    const blocks = decisions[i]?.blocks.filter(b => b.agreed || dated.has(b.taskId)) ?? [];
    return { day, window, context, blocks };
  }).reverse();
}

type Calendar = ReturnType<typeof calendar>;

const finish = (parts: Placed[]) => Math.max(...parts.map(b => b.end));
const start = (parts: Placed[]) => Math.min(...parts.map(b => b.start));

function lastReservation(calendar: Calendar, task: EngineTask, action: ActionWork, until: number, original: Placed[],
  check: CheckDelay): Placed[] {
  const fixed = original.filter(b => b.agreed);
  const pending = fixed.length ? { ...action, continued: true } : action;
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
        task: { ...task, notBefore }, action: { ...pending, minutes: left }, budget,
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
  if (left || finish(original) > finish(reserved)) return original;
  const end = finish(reserved);
  const last = draft.find(slot => slot.day.start < end);
  if (last && last.day.start >= finish(original) && reserved.every(b => b.start >= last.day.start)) {
    const group = action.goalId === null ? [] : task.actions.filter(a => a.goalId === action.goalId).map(a => a.id);
    const together = group.length > 1 && !draft.some(slot => slot.day.start < last.day.start
      && slot.blocks.some(b => group.includes(b.actionId)));
    const allowed = check(together ? group : [action.id], last.day.start);
    if (allowed === undefined) return original;
    if (!allowed) return lastReservation(calendar, task, action, last.day.start, original, check);
  }
  for (const [i, slot] of calendar.entries()) slot.blocks = draft[i]?.blocks ?? slot.blocks;
  return reserved;
}

function preservesRest(input: EngineInput, slots: Calendar) {
  const steps = new Map(input.tasks.flatMap(t => t.actions.map(a => [a.id, { action: a, dueAt: t.dueAt }] as const)));
  return slots.every(({ blocks, window, context }) => {
    const check = restCheck(input, window);
    return blocks.every(b => {
      const step = steps.get(b.actionId);
      if (!step) return false;
      const status = check(b, step.action, b.need, step.dueAt, context.now);
      return !status.missing && !status.invalid;
    });
  });
}

function goalActions(task: EngineTask) {
  const groups = new Map<string, string[]>();
  for (const action of task.actions) {
    if (action.goalId === null) continue;
    const ids = groups.get(action.goalId) ?? [];
    ids.push(action.id);
    groups.set(action.goalId, ids);
  }
  return groups;
}

function reserveTask(slots: Calendar, task: EngineTask, goals: Map<string, string[]>, original: Map<string, Placed[]>,
  limits: Map<string, number>, check: CheckDelay) {
  const keep = new Set<string>();
  for (;;) {
    const draft = slots.map(slot => ({ ...slot }));
    const bounds = new Map(limits);
    const parts = new Map<string, Placed[]>();
    for (const [i, action] of [...task.actions.entries()].reverse()) {
      const placed = original.get(action.id) ?? [];
      const prior = prerequisites(task.actions, i);
      const notBefore = Math.max(task.notBefore ?? -Infinity, ...prior.flatMap(id => original.get(id)?.map(b => b.end) ?? []));
      const until = Math.min(bounds.get(action.id) ?? Infinity, cutoff(task));
      const reserved = keep.has(action.id) ? placed : lastReservation(draft, { ...task, notBefore }, action, until, placed, check);
      parts.set(action.id, reserved);
      const from = start(reserved);
      for (const id of prior) bounds.set(id, Math.min(from, bounds.get(id) ?? Infinity));
    }
    const previous = keep.size;
    for (const ids of goals.values()) {
      const later = ids.flatMap(id => parts.get(id) ?? []);
      const end = finish(later);
      const from = start(later);
      const last = draft.find(slot => slot.day.start < end);
      if (!last || from >= last.day.start) continue;
      const planned = ids.flatMap(id => original.get(id) ?? []);
      if (finish(planned) > last.day.start) continue;
      const first = draft.find(slot => slot.day.start <= from);
      if (first && start(planned) < first.day.start && check(ids, first.day.start)) continue;
      for (const id of ids) keep.add(id);
    }
    if (keep.size === previous) return { draft, parts };
  }
}

function reserve(input: EngineInput, days: PlanningDays, projection: Projection, check: CheckDelay, reference?: Milestone[]) {
  const dated = input.tasks.filter(t => t.dueAt !== null && (t.horizonComplete ?? input.horizonComplete));
  if (!dated.some(t => t.actions.some(a => a.goalId))) return { milestones: [], reservations: [] };
  let slots = calendar(input, days, projection, new Set(dated.map(t => t.id)));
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
  const short = new Set(projection.decision.outlooks.filter(o => o.shortageMinutes > 0).map(o => o.taskId));
  const tasks = dated.sort((a, b) => cutoff(a) - cutoff(b)).map(task => ({ task, goals: goalActions(task) }));
  for (const { task: source, goals } of [...tasks].reverse()) {
    for (const action of source.actions) {
      const parts = byAction.get(action.id) ?? [];
      if (spent(parts) === action.minutes) planned.set(action.id, date(finish(parts)));
      else short.add(source.id);
    }
    if (short.has(source.id)) continue;
    const bounds = new Map<string, number>();
    for (const row of reference ?? []) {
      if (row.taskId !== source.id) continue;
      const ids = goals.get(row.goalId) ?? [];
      const plannedDay = ids.map(id => planned.get(id)).sort().at(-1);
      if (!plannedDay) continue;
      const bySlack = addDays(plannedDay, row.slackDays);
      const limit = row.latestDay < bySlack ? row.latestDay : bySlack;
      const end = planDayStart(addDays(limit, 1), input.timeZone);
      for (const id of ids) bounds.set(id, end);
    }
    const { draft, parts } = reserveTask(slots, orderedTask(source), goals, byAction, bounds, check);
    slots = draft;
    for (const [id, blocks] of parts) latest.set(id, date(finish(blocks)));
  }
  const valid = preservesRest(input, slots);
  const milestones = tasks.flatMap(({ task, goals }) => {
    return [...goals].map(([goalId, ids]) => {
      const plannedDay = ids.every(id => planned.has(id)) ? ids.map(id => planned.get(id)).sort().at(-1) ?? null : null;
      if (short.has(task.id)) {
        const latestDay = plannedDay ?? date(cutoff(task));
        return { taskId: task.id, goalId, plannedDay, latestDay, slackDays: 0 };
      }
      const latestDay = (valid ? ids.map(id => latest.get(id)).sort().at(-1) : plannedDay) ?? input.date;
      const slackDays = plannedDay ? calendarDaysBetween(plannedDay, latestDay) : 0;
      return { taskId: task.id, goalId, plannedDay, latestDay, slackDays };
    });
  });
  const reservations = valid ? slots.reverse().map(s => s.blocks)
    : [projection.decision, ...projection.futureDecisions].map(d => d.blocks);
  return { milestones, reservations };
}

function relaxedWindow(input: EngineInput) {
  const today = input.days[0], last = input.days.at(-1);
  if (!today || !last || today.capacity.source === "legacy") return;
  const due = input.tasks.flatMap(t =>
    t.dueAt !== null && (t.horizonComplete ?? input.horizonComplete) && t.dueAt > input.now ? [t.dueAt] : []);
  if (!due.length || !input.tasks.some(t => t.actions.some(a => a.goalId))) return;
  const latest = Math.max(...due);
  const horizon = due.length === 1 ? last.date : localDate(latest, input.timeZone);
  const tasks = input.tasks.map(task => {
    if (task.dueAt === null || task.dueAt <= input.now || !(task.horizonComplete ?? input.horizonComplete)) return task;
    const extra = calendarDaysBetween(localDate(task.dueAt, input.timeZone), horizon);
    return extension(input, task, extra) ?? task;
  });
  const days = input.days.map((day, i) => {
    const projected = projectCapacity(today.capacity, i);
    const { time, cognitive, physical } = day.capacity;
    if (time >= projected.time && cognitive >= projected.cognitive && physical >= projected.physical) return day;
    return { ...day, capacity: {
      ...day.capacity, time: Math.max(time, projected.time), cognitive: Math.max(cognitive, projected.cognitive),
      physical: Math.max(physical, projected.physical),
    } };
  });
  if (tasks.some((t, i) => t !== input.tasks[i]) || days.some((d, i) => d !== input.days[i])) return { ...input, days, tasks };
}

export function milestonesFor(input: EngineInput, days: PlanningDays, projection: Projection, replay?: Replay) {
  let replans = 0;
  const checks = (source: EngineInput, calendar: PlanningDays, before: Projection): CheckDelay => {
    const results = new Map<string, boolean>();
    return (ids, until) => {
      if (!replay) return true;
      const key = JSON.stringify([until, ...ids]);
      const previous = results.get(key);
      if (previous !== undefined) return previous;
      if (replans >= MAX_MILESTONE_REPLANS) return;
      replans++;
      const declined = [...source.declined, ...ids.map(actionId => ({ actionId, until }))];
      const after = replay({ ...source, declined }, calendar);
      const allowed = !displaced(source, before, after).length;
      results.set(key, allowed);
      return allowed;
    };
  };
  const nominal = replay && projection.decision.outlooks.some(o => !o.shortageMinutes) && relaxedWindow(input);
  let reference: Milestone[] | undefined;
  if (nominal) {
    const calendar = planningDays(nominal);
    const before = replay(nominal, calendar);
    replans++;
    reference = reserve(nominal, calendar, before, checks(nominal, calendar, before)).milestones;
  }
  return { ...reserve(input, days, projection, checks(input, days, projection), reference), replans };
}
