import { dayMs } from "../day";
import type { Member } from "../teams/members";
import { assignees, type Task, type TaskDates } from "./tasks";

export type Scale = "day" | "week";
export interface TimelinePeriod { scale: Scale; weekOffset: number }
type RowMember = Pick<Member, "id" | "name">;

const isoDay = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);

export function shiftDates(task: TaskDates, days: number): TaskDates {
  const shift = (value?: string | null) => value && isoDay(Date.parse(value) / dayMs + days);
  return { startAt: shift(task.startAt), dueAt: shift(task.dueAt) };
}

function partitionByPeriod(tasks: readonly Task[], monday: number, days: number) {
  const offset = (date: string) => Date.parse(date) / dayMs - monday;
  const undated: Task[] = [];
  const visible: { task: Task; start: number; end: number }[] = [];
  const outOfRange: Task[] = [];
  for (const task of tasks) {
    if (!task.dueAt) {
      undated.push(task);
      continue;
    }
    const start = Math.max(0, offset(task.startAt || task.dueAt));
    const end = Math.min(days, offset(task.dueAt) + 1);
    if (start < end) visible.push({ task, start, end });
    else outOfRange.push(task);
  }
  return { visible, undated, outOfRange };
}

export function layoutTimeline(tasks: readonly Task[], members: readonly RowMember[], scale: Scale, today: Date, weekOffset = 0) {
  const step = scale === "day" ? 1 : 7;
  const days = scale === "day" ? 14 : 42;
  const todayIndex = (today.getDay() + 6) % 7 - weekOffset * 7;
  const monday = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / dayMs - todayIndex;
  const ticks = Array.from({ length: days / step }, (_, i) => new Date((monday + i * step) * dayMs));
  const { visible, undated, outOfRange } = partitionByPeriod(tasks, monday, days);
  const spans = visible.map(({ task, start, end }) => {
    const point = !task.startAt;
    const labelOutside = point || (end - start) / days < 0.08;
    const labelDays = labelOutside ? Math.ceil(days / 8) : 0;
    const labelFirst = end + labelDays > days;
    const left = labelFirst ? start - labelDays : start;
    const right = labelFirst ? end : end + labelDays;
    return { task, start, end, left, right, point, labelOutside, labelFirst, owners: assignees(task) };
  }).sort((a, b) => a.left - b.left || a.right - b.right);
  const rows = members.map(member => {
    const ends: number[] = [];
    const assigned = spans.filter(({ owners }) => member.id ? owners.includes(member.id) : !owners.length);
    const items = assigned.map(span => {
      const available = ends.findIndex(end => end <= span.left);
      const lane = available < 0 ? ends.length : available;
      ends[lane] = span.right;
      return { ...span, lane };
    });
    return { member, items };
  });
  return { days, first: isoDay(monday), last: isoDay(monday + days - 1), todayIndex, ticks, rows, undated, outOfRange, outOfRangeCount: outOfRange.length };
}
