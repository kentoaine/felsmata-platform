import { model } from "../capacity/model.js";
import { calendarDaysBetween, MINUTE, planDateFor } from "../time.js";
import { duration } from "./budget.js";
import { reachableTask } from "./dependencies.js";
import { SMALLEST_PIECE } from "./piece.js";
import type { DayDecision, EngineInput, EngineTask, Milestone, PendingAction, Projection } from "./types.js";
import { type auditWindow, workDeadline } from "./verification-limits.js";
import type { Violation } from "./verify.js";

type Calendar = ReturnType<typeof auditWindow>[];

export function shortage(projection: Projection, taskId: string) {
  const row = projection.decision.outlooks.find(o => o.taskId === taskId);
  if (!row) return 0;
  let left = row.remainingMinutes;
  for (const day of [projection.decision, ...projection.futureDecisions]) {
    for (const block of day.blocks) if (block.taskId === taskId) left -= duration(block);
  }
  return Math.max(left, row.shortageMinutes);
}

export function displaced(input: EngineInput, before: Projection, result: Projection, taskId?: string) {
  const violations: Violation[] = [];
  const conflicts = [result.decision, ...result.futureDecisions].flatMap(d => d.conflicts);
  for (const day of [before.decision, ...before.futureDecisions]) {
    for (const block of day.blocks) {
      if (block.agreed && conflicts.some(c => c.actionId === block.actionId && c.start === block.start)) {
        violations.push({ date: input.date, kind: "displaced", taskId: block.taskId });
      }
    }
  }
  for (const row of before.decision.outlooks) {
    if (row.taskId === taskId || row.outlook === "unknown") continue;
    if (shortage(result, row.taskId) > shortage(before, row.taskId)) {
      violations.push({ date: input.date, kind: "displaced", taskId: row.taskId });
    }
  }
  return violations;
}

function available(input: EngineInput, calendar: Calendar, until: number, fixed: number) {
  const room = { total: 0, cognitive: 0, physical: 0 };
  for (const [index, day] of calendar.entries()) {
    if (day.start >= until) break;
    const free = day.free.reduce((total, [s, e]) => total + Math.max(0, Math.min(e, until) - Math.max(s, input.now)), 0) / MINUTE;
    const total = index === 0 ? Math.min(free + fixed, Math.max(fixed, day.limits.total - input.doneMinutesToday))
      : Math.min(free * model.day.availablePercent / 100, day.limits.total);
    room.total += total;
    for (const axis of ["cognitive", "physical"] as const) {
      const limit = index ? day.limits[axis] : Math.max(fixed, day.limits[axis] - input.doneHeavyMinutesToday[axis]);
      room[axis] += Math.min(total, limit);
    }
  }
  return room;
}

export function auditOutlooks(input: EngineInput, calendar: Calendar, decision: DayDecision, progress: Map<string, number>) {
  const invalid: Violation[] = [];
  const legacy = input.days[0]?.capacity.source === "legacy";
  const rows = new Map(decision.outlooks.map(o => [o.taskId, o]));
  const fixed = decision.blocks.reduce((n, b) => n + (b.agreed ? (b.end - b.start) / MINUTE : 0), 0);
  const ordered = input.tasks.filter(t => t.actions.length && t.dueAt !== null)
    .sort((a, b) => workDeadline(a) - workDeadline(b));
  const work = { total: 0, cognitive: 0, physical: 0 };
  let reported = 0;
  for (const [index, task] of ordered.entries()) {
    const row = rows.get(task.id);
    const known = task.horizonComplete ?? input.horizonComplete;
    const until = workDeadline(task);
    const left = known && !legacy ? task.actions.reduce((sum, a) => sum + a.minutes - (progress.get(a.id) ?? 0), 0) : 0;
    for (const a of reachableTask(task).actions) {
      if (!known || until <= input.now) continue;
      const minutes = a.minutes * model.day.estimateFactor;
      work.total += minutes;
      if (a.demand.cognitive === 3 || (legacy && a.demand.physical === 3)) work.cognitive += minutes;
      if (a.demand.physical === 3 || (legacy && a.demand.cognitive === 3)) work.physical += minutes;
    }
    let deficit = 0;
    const next = ordered[index + 1];
    if (until > input.now && (!next || workDeadline(next) !== until)) {
      const room = available(input, calendar, until, fixed);
      deficit = Math.ceil(Math.max(work.total - room.total, work.cognitive - room.cognitive, work.physical - room.physical) - reported);
    }
    if (known && until > input.now) reported += row?.shortageMinutes ?? 0;
    if (!row || !Number.isInteger(row.shortageMinutes) || row.shortageMinutes < Math.max(0, left, deficit)
      || (row.shortageMinutes > 0 && row.outlook !== "short" && row.outlook !== "overdue")) {
      invalid.push({ date: input.date, kind: "outlook", taskId: task.id });
    }
  }
  return invalid;
}

function minimumSuffix(task: EngineTask, action: PendingAction) {
  const required = new Set([action.id]);
  let minutes = action.splittable && action.minutes >= 2 * SMALLEST_PIECE ? SMALLEST_PIECE : action.minutes;
  for (const id of required) {
    for (const [i, step] of task.actions.entries()) {
      if (required.has(step.id)) continue;
      const depends = step.after?.includes(id) ?? task.actions.slice(0, i).some(a => a.id === id);
      if (depends) {
        required.add(step.id);
        minutes += step.minutes;
      }
    }
  }
  return minutes;
}

function fitsAfter(calendar: Calendar, index: number, task: EngineTask, actions: PendingAction[]) {
  const until = workDeadline(task);
  let room = 0;
  for (const day of calendar.slice(index)) {
    if (day.start >= until) break;
    const free = day.free.reduce((sum, [s, e]) => sum + Math.max(0, Math.min(e, until) - s), 0) / MINUTE;
    room += Math.min(free, day.limits.total);
  }
  return actions.some(action => minimumSuffix(task, action) <= room);
}

export function auditMilestones(input: EngineInput, calendar: Calendar, rows: Milestone[], short: Set<string>,
  progress: Map<string, number>, last: Map<string, string>) {
  const invalid: Violation[] = [];
  const grouped = new Map<string, Map<string, PendingAction[]>>();
  const tasks = new Map<string, EngineTask>();
  for (const task of input.tasks) {
    if (task.dueAt === null || !(task.horizonComplete ?? input.horizonComplete)) continue;
    const goals = new Map<string, PendingAction[]>();
    for (const action of task.actions) {
      if (progress.get(action.id) !== action.minutes) short.add(task.id);
      if (action.goalId === null) continue;
      const actions = goals.get(action.goalId) ?? [];
      actions.push(action);
      goals.set(action.goalId, actions);
    }
    if (!goals.size) continue;
    grouped.set(task.id, goals);
    tasks.set(task.id, task);
  }
  const cutoffs = new Map<number, string>();
  for (const { taskId, goalId, plannedDay, latestDay, slackDays } of rows) {
    const task = tasks.get(taskId);
    const goals = grouped.get(taskId);
    const steps = goals?.get(goalId);
    const violation = { date: input.date, kind: "milestone" as const, taskId, goalId };
    if (!task || !steps) {
      invalid.push(violation);
      continue;
    }
    goals?.delete(goalId);
    const complete = steps.every(a => progress.get(a.id) === a.minutes);
    const finish = complete ? steps.map(a => last.get(a.id)).sort().at(-1) : null;
    const until = workDeadline(task);
    const cutoff = cutoffs.get(until) ?? planDateFor(new Date(until - 1).toISOString(), input.timeZone);
    cutoffs.set(until, cutoff);
    if (short.has(taskId)) {
      if (finish !== plannedDay || slackDays !== 0 || latestDay !== (cutoff < input.date ? cutoff : input.date)) {
        invalid.push(violation);
      }
      continue;
    }
    const index = input.days.findIndex(d => d.date === latestDay);
    if (finish !== plannedDay || latestDay > cutoff || slackDays < 0
      || slackDays !== (plannedDay ? calendarDaysBetween(plannedDay, latestDay) : 0)
      || (plannedDay && (index < 0 || (slackDays > 0 && !fitsAfter(calendar, index, task, steps))))) {
      invalid.push(violation);
    }
  }
  for (const [taskId, goals] of grouped) {
    for (const goalId of goals.keys()) invalid.push({ date: input.date, kind: "milestone", taskId, goalId });
  }
  return invalid;
}
