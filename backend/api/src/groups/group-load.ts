import { addDays, atLocal } from "@felsmata/rhythm";
import { z } from "zod";
import type { Db } from "../db";
import { loadGroupConditions } from "./group-conditions";
import { checkListLimit, groupFilter } from "./group-http";

const thresholds = {
  heavy: { meetingMinutes: 600, dueTasks: 3 },
  low: { meetingMinutes: 300, dueTasks: 1 },
  light: { underMinutes: 180, dueTasks: 0 },
};

export const assignee = z.strictObject({ user_id: z.uuid() });
export const openTask = z.strictObject({ id: z.uuid(), due_at: z.iso.date().nullable(), assignments: z.array(assignee) });
export const attendance = z.enum(["attending", "declined", "async"]).nullable();
const timestamp = z.iso.datetime({ offset: true });
export const meetingTime = z.object({
  start_at: timestamp, end_at: timestamp,
  participants: z.array(z.object({ user_id: z.uuid(), attendance })),
});
export const meetingColumns = "start_at,end_at,participants:fm_group_meeting_participants(user_id,attendance)";
export function joining(person: z.infer<typeof meetingTime>["participants"][number]) {
  return person.attendance === null || person.attendance === "attending";
}

async function openTeamTasks(db: Db, groupId: string) {
  const query = "select=id,due_at,assignments:fm_group_task_assignments(user_id)"
    + `&${groupFilter(groupId)}&scope=eq.team&status=in.(todo,doing)&order=id.asc`;
  return db.selectAll("fm_group_tasks", query, openTask);
}

type Counts = {
  meetingMinutes: number; dueTasks: number;
  level?: Awaited<ReturnType<typeof loadGroupConditions>>[number]["level"];
};
export function heavyReason({ meetingMinutes, dueTasks, level }: Counts) {
  if (level === "low" && (meetingMinutes >= thresholds.low.meetingMinutes || dueTasks >= thresholds.low.dueTasks)) return "capacity_low";
  if (dueTasks >= thresholds.heavy.dueTasks) return "near_deadline";
  if (meetingMinutes >= thresholds.heavy.meetingMinutes) return "week_heavy";
}

function classify(counts: Counts): "light" | "normal" | "heavy" {
  if (heavyReason(counts)) return "heavy";
  const { level, meetingMinutes, dueTasks } = counts;
  if (level !== "low" && meetingMinutes < thresholds.light.underMinutes && dueTasks === thresholds.light.dueTasks) return "light";
  return "normal";
}

export function weekStart(day: string) {
  return addDays(day, 1 - (new Date(day).getUTCDay() || 7));
}

export async function weeklyLoad(db: Db, groupId: string, day: string, zone: string) {
  const { week, members } = await weeklyLoadWithTasks(db, groupId, day, zone);
  return { week, members };
}

export async function weeklyLoadWithTasks(db: Db, groupId: string, day: string, zone: string) {
  const members = await loadGroupConditions(db, groupId);
  checkListLimit(members);
  const start = weekStart(day);
  const end = addDays(start, 6);
  const from = atLocal(start, 0, zone);
  const until = atLocal(addDays(start, 7), 0, zone);
  const query = `select=${meetingColumns}&${groupFilter(groupId)}&end_at=gt.${new Date(from).toISOString()}`
    + `&start_at=lt.${new Date(until).toISOString()}&order=start_at.asc,id.asc`;
  const [meetings, tasks] = await Promise.all([
    db.selectAll("fm_group_meetings", query, meetingTime), openTeamTasks(db, groupId),
  ]);
  const counts = new Map(members.map(({ user_id: userId, state: share, level }) => [userId, {
    userId, share, ...(share === "shared" ? { level } : {}), meetingMinutes: 0, dueTasks: 0, openTasks: 0,
  }]));
  for (const { start_at, end_at, participants } of meetings) {
    const duration = Math.min(until, Date.parse(end_at)) - Math.max(from, Date.parse(start_at));
    if (duration <= 0) continue;
    for (const participant of participants) {
      const totals = counts.get(participant.user_id);
      if (totals && joining(participant)) totals.meetingMinutes += Math.ceil(duration / 60_000);
    }
  }
  for (const { due_at, assignments } of tasks) {
    for (const { user_id } of assignments) {
      const totals = counts.get(user_id);
      if (!totals) continue;
      totals.openTasks++;
      if (due_at && due_at >= start && due_at <= end) totals.dueTasks++;
    }
  }
  return { tasks, week: { start, end }, members: Array.from(counts.values(), totals => ({ ...totals, load: classify(totals) })) };
}
