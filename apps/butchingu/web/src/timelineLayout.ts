import { assignees, type Member, type Task } from "./tasks";

const dayMs = 86_400_000;
export type Scale = "day" | "week";
type RowMember = Pick<Member, "id" | "name">;

export function layoutTimeline(tasks: readonly Task[], members: readonly RowMember[], scale: Scale, today: Date) {
  const step = scale === "day" ? 1 : 7;
  const days = scale === "day" ? 14 : 42;
  const todayIndex = (today.getDay() + 6) % 7;
  const monday = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / dayMs - todayIndex;
  const offset = (date: string) => Date.parse(date) / dayMs - monday;
  const ticks = Array.from({ length: days / step }, (_, i) => new Date((monday + i * step) * dayMs));
  const undated = tasks.filter(task => !task.dueAt);
  const spans = tasks.flatMap(task => {
    if (!task.dueAt) return [];
    const start = Math.max(0, offset(task.startAt || task.dueAt));
    const end = Math.min(days, offset(task.dueAt) + 1);
    if (start >= end) return [];
    const point = !task.startAt;
    const labelOutside = point || (end - start) / days < 0.08;
    const labelDays = labelOutside ? Math.ceil(days / 8) : 0;
    const labelFirst = end + labelDays > days;
    const left = labelFirst ? start - labelDays : start;
    const right = labelFirst ? end : end + labelDays;
    return [{ task, start, end, left, right, point, labelOutside, labelFirst, owners: assignees(task) }];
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
  return { days, todayIndex, ticks, rows, undated };
}
