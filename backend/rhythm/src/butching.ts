import { MINUTE, addDays, atLocal, floorTo, iso, localDate, localMinuteOfDay, parse } from "./time.js";
import type { CalendarEvent, DeadlineAllocation, TaskItem } from "./types.js";

export type ButchingCandidate =
  | { kind: "reduce_scope"; taskId: string; minutes: number; resolvesMinutes: number }
  | { kind: "extend_deadline"; taskId: string; days: number; newDueAt: string; resolvesMinutes: number }
  | { kind: "decline_event"; eventId: string; start: string; end: string; resolvesMinutes: number };

const KIND_ORDER = { reduce_scope: 0, extend_deadline: 1, decline_event: 2 };

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function candidateId(candidate: ButchingCandidate): string {
  return candidate.kind === "decline_event" ? candidate.eventId : candidate.taskId;
}

function sumUnplaced(allocations: DeadlineAllocation[]): number {
  return allocations.reduce((sum, a) => sum + a.unplacedMinutes, 0);
}

function extendedDueAt(due: number, days: number, timeZone: string): string | undefined {
  const date = addDays(localDate(due, timeZone), days);
  const minute = localMinuteOfDay(due, timeZone);
  const extended = atLocal(date, minute, timeZone) + (due - floorTo(due, 1));
  if (localDate(extended, timeZone) !== date || localMinuteOfDay(extended, timeZone) !== minute) return undefined;
  const timestamp = iso(extended, timeZone);
  const milliseconds = new Date(due).getUTCMilliseconds();
  if (milliseconds === 0) return timestamp;
  return timestamp.slice(0, -6) + "." + String(milliseconds).padStart(3, "0") + timestamp.slice(-6);
}

export function butchingCandidates({ now, timeZone, knownThrough, tasks, events, allocations, whatIf }: {
  now: number; timeZone: string; knownThrough: number;
  tasks: TaskItem[]; events: CalendarEvent[]; allocations: DeadlineAllocation[];
  whatIf: (tasks: TaskItem[]) => DeadlineAllocation[];
}): ButchingCandidate[] {
  const isShort = (a: DeadlineAllocation) => a.horizonComplete && a.unplacedMinutes > 0 && Date.parse(a.dueAt) > now;
  const short = allocations.filter(isShort).sort((a, b) =>
    Date.parse(a.dueAt) - Date.parse(b.dueAt) || compareIds(a.taskId, b.taskId));
  if (short.length === 0) return [];

  const shortage = sumUnplaced(short);
  const candidates: ButchingCandidate[] = short.map(({ taskId, unplacedMinutes }) => ({
    kind: "reduce_scope", taskId, minutes: unplacedMinutes, resolvesMinutes: unplacedMinutes,
  }));
  const originalUnplaced = new Map(allocations.map(a => [a.taskId, a.unplacedMinutes]));
  const fixedDeadlines = new Set(tasks.filter(t => t.deadlineFlexible === false).map(t => t.id));
  for (const { taskId, dueAt } of short.filter(a => !fixedDeadlines.has(a.taskId)).slice(0, 3)) {
    const due = parse(dueAt);
    for (let days = 1; days <= 6; days++) {
      const newDueAt = extendedDueAt(due, days, timeZone);
      if (newDueAt === undefined) continue;
      if (parse(newDueAt) > knownThrough) break;
      const trial = whatIf(tasks.map(task => task.id === taskId ? { ...task, dueAt: newDueAt } : task));
      const target = trial.find(a => a.taskId === taskId);
      if (!target?.horizonComplete || target.unplacedMinutes !== 0) continue;
      if (trial.some(a => a.unplacedMinutes > (originalUnplaced.get(a.taskId) ?? 0))) continue;
      const resolvesMinutes = shortage - sumUnplaced(trial.filter(isShort));
      if (resolvesMinutes > 0) {
        candidates.push({ kind: "extend_deadline", taskId, days, newDueAt, resolvesMinutes });
        break;
      }
    }
  }

  for (const event of events) {
    if (event.category !== "work" || event.allDay) continue;
    const start = Date.parse(event.start);
    if (start <= now) continue;
    const affected = short.filter(a => Date.parse(a.dueAt) > start);
    const latest = affected.at(-1);
    if (!latest) continue;
    const end = Math.min(Date.parse(event.end), Date.parse(latest.dueAt));
    const freeMinutes = (end - start) / MINUTE;
    const resolvesMinutes = Math.min(freeMinutes, sumUnplaced(affected));
    if (resolvesMinutes > 0) {
      candidates.push({ kind: "decline_event", eventId: event.id, start: event.start, end: event.end, resolvesMinutes });
    }
  }

  return candidates.sort((a, b) =>
    Number(b.resolvesMinutes >= shortage) - Number(a.resolvesMinutes >= shortage)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || b.resolvesMinutes - a.resolvesMinutes
    || compareIds(candidateId(a), candidateId(b))).slice(0, 5);
}
