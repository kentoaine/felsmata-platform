import { STEP_MINUTES, type PlacementCapacity } from "./condition-placement.js";
import { busyBetween, datedIntervals, gaps } from "./day.js";
import { focusSlots, STANDARD_CAPACITY } from "./focus-time.js";
import { addDays, atLocal, floorTo, iso, localDate, localMinuteOfDay, parse } from "./time.js";
import type { CalendarEvent, DeadlineAllocation, TaskItem } from "./types.js";

export type ButchingCandidate =
  | { kind: "reduce_scope"; taskId: string; actionCount: number; resolvesActions: number }
  | { kind: "extend_deadline"; taskId: string; days: number; newDueAt: string; resolvesActions: number }
  | { kind: "decline_event"; eventId: string; start: string; end: string; resolvesActions: number };

const KIND_ORDER = { reduce_scope: 0, extend_deadline: 1, decline_event: 2 };

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function candidateId(candidate: ButchingCandidate): string {
  return candidate.kind === "decline_event" ? candidate.eventId : candidate.taskId;
}

function sumUnplaced(allocations: DeadlineAllocation[]): number {
  return allocations.reduce((sum, a) => sum + a.unplacedActions, 0);
}

function extendedDueAt(due: number, days: number, timeZone: string): string | undefined {
  const date = addDays(localDate(due, timeZone), days);
  const minute = localMinuteOfDay(due, timeZone);
  const extended = atLocal(date, minute, timeZone) + (due - floorTo(due, 1));
  if (localDate(extended, timeZone) !== date || localMinuteOfDay(extended, timeZone) !== minute) return undefined;
  return iso(extended, timeZone);
}

export function butchingCandidates({
  now, timeZone, knownThrough, tasks, events, allocations, whatIf,
  todayCapacity = STANDARD_CAPACITY, futureCapacity = STANDARD_CAPACITY,
}: {
  now: number; timeZone: string; knownThrough: number;
  tasks: TaskItem[]; events: CalendarEvent[]; allocations: DeadlineAllocation[];
  whatIf: (tasks: TaskItem[]) => DeadlineAllocation[];
  todayCapacity?: PlacementCapacity; futureCapacity?: PlacementCapacity;
}): ButchingCandidate[] {
  const isShort = (a: DeadlineAllocation) => a.horizonComplete && a.unplacedActions > 0 && Date.parse(a.dueAt) > now;
  const short = allocations.filter(isShort).sort((a, b) =>
    Date.parse(a.dueAt) - Date.parse(b.dueAt) || compareIds(a.taskId, b.taskId));
  if (short.length === 0) return [];

  const shortage = sumUnplaced(short);
  const candidates: ButchingCandidate[] = short.map(({ taskId, unplacedActions }) => ({
    kind: "reduce_scope", taskId, actionCount: unplacedActions, resolvesActions: unplacedActions,
  }));
  const originalUnplaced = new Map(allocations.map(a => [a.taskId, a.unplacedActions]));
  const fixedDeadlines = new Set(tasks.filter(t => t.deadlineFlexible === false).map(t => t.id));
  for (const { taskId, dueAt } of short.filter(a => !fixedDeadlines.has(a.taskId)).slice(0, 3)) {
    const due = parse(dueAt);
    for (let days = 1; days <= 6; days++) {
      const newDueAt = extendedDueAt(due, days, timeZone);
      if (newDueAt === undefined) continue;
      if (parse(newDueAt) > knownThrough) break;
      const trial = whatIf(tasks.map(task => task.id === taskId ? { ...task, dueAt: newDueAt } : task));
      const target = trial.find(a => a.taskId === taskId);
      if (!target?.horizonComplete || target.unplacedActions !== 0) continue;
      if (trial.some(a => a.unplacedActions > (originalUnplaced.get(a.taskId) ?? 0))) continue;
      const resolvesActions = shortage - sumUnplaced(trial.filter(isShort));
      if (resolvesActions > 0) {
        candidates.push({ kind: "extend_deadline", taskId, days, newDueAt, resolvesActions });
        break;
      }
    }
  }

  const today = localDate(now, timeZone);
  const used = new Map<string, number>();
  for (const { days } of allocations) {
    for (const { date, actionCount } of days) used.set(date, (used.get(date) ?? 0) + actionCount);
  }
  for (const event of events) {
    if (event.category !== "work" || event.allDay) continue;
    const start = Date.parse(event.start);
    if (start <= now) continue;
    const affected = short.filter(a => Date.parse(a.dueAt) > start);
    const latest = affected.at(-1);
    if (!latest) continue;
    const end = Math.min(Date.parse(event.end), Date.parse(latest.dueAt));
    const other = busyBetween(events.filter(e => e.id !== event.id), start, end);
    const windows = gaps(other, start, end, STEP_MINUTES).flatMap(([s, e]) => datedIntervals(s, e, timeZone));
    const free = [...new Set(windows.map(w => w.date))].flatMap(date =>
      focusSlots(windows.filter(w => w.date === date), date === today ? todayCapacity : futureCapacity, used.get(date)));
    let resolvesActions = 0;
    for (const task of affected) {
      const due = Date.parse(task.dueAt);
      const fits = free.filter(slot => slot.end <= due).length;
      resolvesActions = Math.min(fits, resolvesActions + task.unplacedActions);
    }
    if (resolvesActions > 0) {
      candidates.push({ kind: "decline_event", eventId: event.id, start: event.start, end: event.end, resolvesActions });
    }
  }

  return candidates.sort((a, b) =>
    Number(b.resolvesActions >= shortage) - Number(a.resolvesActions >= shortage)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || b.resolvesActions - a.resolvesActions
    || compareIds(candidateId(a), candidateId(b))).slice(0, 5);
}
