import type { ActionWork } from "../action-work.js";
import { addDays, atLocal, calendarDaysBetween, ceilTo, localDate, localMinuteOfDay, MINUTE, planDayStart } from "../time.js";
import { cutoff } from "./deadlines.js";
import { orderedTask } from "./dependencies.js";
import { minimumPiece, needOf, reviewWork } from "./piece.js";
import type { EngineInput, EngineTask, PlanChange, Projection } from "./types.js";

export interface Revision {
  input: EngineInput;
  actionId?: string;
}

export function dayPauses(tasks: EngineTask[], declined: EngineInput["declined"], dayEnd: number, timeZone: string) {
  const setAside = new Set(declined.filter(d => d.until >= dayEnd).map(d => d.actionId));
  const paused = new Set<string>();
  const adjusted = tasks.map(task => {
    if (!task.actions.every(a => setAside.has(a.id))) return task;
    paused.add(task.id);
    const dateOnly = task.dueAt !== null && localMinuteOfDay(task.dueAt, timeZone) === 1439;
    return dateOnly && (task.workUntil ?? Infinity) <= dayEnd ? { ...task, workUntil: undefined } : task;
  });
  return { tasks: adjusted, setAside, paused };
}

function withDayPauses(input: EngineInput, dayEnd: number) {
  if (!input.declined.length) return input;
  const { tasks } = dayPauses(input.tasks, input.declined, dayEnd, input.timeZone);
  return { ...input, tasks };
}

export function extension(input: EngineInput, task: EngineTask, days: number) {
  const { timeZone } = input;
  const { dueAt, workUntil } = task;
  const last = input.days.at(-1);
  if (!last || dueAt === null || !Number.isSafeInteger(days) || days < 1
    || days > calendarDaysBetween(localDate(dueAt, timeZone), last.date) + 1) return;
  const shift = (time: number) => atLocal(addDays(localDate(time, timeZone), days), localMinuteOfDay(time, timeZone), timeZone)
    + time % MINUTE;
  const deadline = shift(dueAt);
  if (deadline <= input.now || deadline > planDayStart(addDays(last.date, 1), timeZone)) return;
  if (input.calendarChecked === false && deadline > planDayStart(addDays(input.date, 1), timeZone)) return;
  const eve = addDays(localDate(deadline, timeZone), -1);
  const bedtime = localMinuteOfDay(deadline, timeZone) === 1439 ? input.days.find(d => d.date === eve)?.bedtime : undefined;
  return { ...task, dueAt: deadline, workUntil: bedtime ?? (workUntil === undefined ? undefined : shift(workUntil)), horizonComplete: true };
}

function reducedScope(task: EngineTask, drop: Set<string>) {
  const replacements = new Map<string, string[]>();
  const actions: ActionWork[] = [];
  for (const action of orderedTask(task).actions) {
    const after = action.after && [...new Set(action.after.flatMap(id => replacements.get(id) ?? [id]))];
    if (drop.has(action.id)) replacements.set(action.id, after ?? []);
    else actions.push(after ? { ...action, after } : action);
  }
  return { ...task, actions };
}

function defer(input: EngineInput, ids: string[], until: number): EngineInput {
  const pending = new Set(ids);
  const agreed = input.agreed.filter(a => !pending.has(a.actionId) || a.start >= until);
  for (const d of input.declined) if (d.until === until) pending.delete(d.actionId);
  const declined = [...input.declined, ...Array.from(pending, actionId => ({ actionId, until }))];
  return { ...input, agreed, declined };
}

export function* revisions(input: EngineInput, before: Projection, change: PlanChange): Generator<Revision> {
  const task = input.tasks.find(t => t.id === change.taskId);
  if (!task) return;
  const replace = (next: EngineTask) => ({ ...input, tasks: input.tasks.map(t => t === task ? next : t) });
  const tomorrow = planDayStart(addDays(input.date, 1), input.timeZone);
  const fixed = new Set([input.agreed, ...input.days.slice(1).map(d => d.agreed ?? [])].flat().map(a => a.actionId));
  const row = before.decision.outlooks.find(o => o.taskId === task.id);
  switch (change.kind) {
    case "decline": {
      const ids = task.actions.filter(a => !change.actionId || a.id === change.actionId).map(a => a.id);
      const until = change.until ?? tomorrow;
      if (ids.length && Number.isFinite(until) && until > input.now && until <= tomorrow) {
        yield { input: withDayPauses(defer(input, ids, until), tomorrow) };
      }
      return;
    }
    case "deadline": {
      const revised = extension(input, task, change.extendDays);
      if (revised) yield { input: withDayPauses(replace(revised), tomorrow) };
      return;
    }
    case "earlier": {
      const extra = change.minutesToday;
      if (!row || !Number.isInteger(extra) || extra <= 0 || extra > before.decision.limitMinutes - before.decision.usedMinutes) return;
      yield { input: { ...input, targetToday: { taskId: task.id, minutes: row.todayMinutes + extra } } };
      return;
    }
    case "scope": {
      const ids = change.dropIds;
      const drop = new Set(ids);
      if (drop.size && drop.size === ids.length && ids.every(id => !fixed.has(id) && task.actions.some(a => a.id === id && a.skippable))) {
        yield { input: replace(reducedScope(task, drop)) };
      }
      return;
    }
    case "team":
      if (task.teamLinked && !task.actions.some(a => fixed.has(a.id))) {
        yield { input: { ...input, tasks: input.tasks.filter(t => t !== task) } };
      }
      return;
    case "move": {
      if (input.days.length < 2 || input.calendarChecked === false) return;
      const moved = new Set<string>();
      for (const b of before.decision.blocks) {
        if (b.taskId === task.id || moved.has(b.actionId) || b.start < input.now || b.start >= cutoff(task)) continue;
        const other = input.tasks.find(t => t.id === b.taskId);
        if (!other || cutoff(other) <= Math.max(tomorrow, cutoff(task))) continue;
        moved.add(b.actionId);
        yield { input: defer(input, [b.actionId], tomorrow), actionId: b.actionId };
      }
      return;
    }
    case "prep":
    case "split":
      for (const action of task.actions) {
        if (fixed.has(action.id)) continue;
        if (change.kind === "prep" && (input.preparationAllowed === false || action.aiAssist !== "prep")) continue;
        if (change.kind === "split" && action.splittable) continue;
        const work = change.kind === "prep" ? reviewWork(action, false) : { ...action, splittable: true };
        if (change.kind === "prep" && work.minutes >= action.minutes) continue;
        const actions = task.actions.map(a => a === action ? work : a);
        yield { input: replace({ ...task, actions }), actionId: action.id };
      }
      return;
    case "place":
      if (!row) return;
      for (const step of placeSteps(input, task)) {
        if (change.toPlace !== step.kind || step.minutes !== change.minutesToday || fixed.has(step.actionId)) continue;
        const { actionId, start, end, minutes } = step;
        const targetToday = { taskId: task.id, minutes: row.todayMinutes + minutes, step: { actionId, start, end } };
        yield { input: { ...input, targetToday }, actionId };
      }
  }
}

export function* placeSteps(input: EngineInput, task: EngineTask) {
  const here = input.places?.find(p => p.start <= input.now && input.now < p.end);
  if (!here) return;
  const today = input.days[0];
  if (!today) return;
  for (const action of task.actions) {
    const minutes = minimumPiece(action);
    const times = input.times[needOf(action)];
    for (const span of input.places ?? []) {
      if (span.kind === here.kind || (action.place && action.place !== span.kind)) continue;
      const fits = (w: { start: number; end: number; source?: string }) =>
        w.source === "place" && w.start <= span.start && w.end >= span.end;
      if (!times?.suits.some(fits) && !times?.tendencies?.some(t => fits(t) && t.weight > 0)) continue;
      for (const gap of today.free) {
        const start = ceilTo(Math.max(input.now, span.start, gap.start), 5);
        const end = Math.min(span.end, gap.end, cutoff(task));
        if (start + minutes * MINUTE <= end) yield { actionId: action.id, kind: span.kind, start, end, minutes };
      }
    }
  }
}
