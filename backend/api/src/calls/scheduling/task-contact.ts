import { addDays, firstReadyAction, planDateFor, planDayStart } from "@felsmata/rhythm";
import { z } from "zod";
import type { Db } from "../../db";
import type { Env } from "../../env";
import type { PlanningTask } from "../../models";
import { actionWorks } from "../../tasks/action-works";
import { listTasks } from "../../tasks/task-data";
import type { LadderPlan } from "./call-rules";
import { schedulerFor } from "./scheduler";

const pendingTask = z.object({ status: z.enum(["open", "inbox"]) });

export async function syncInboxRead(
  { CALL_SCHEDULER }: Partial<Pick<Env, "CALL_SCHEDULER">>, userId: string, checkedAt: number, tasks: PlanningTask[],
) {
  if (!CALL_SCHEDULER) return;
  const newest = tasks.reduce((latest, row) => row.status === "inbox" ? Math.max(latest, Date.parse(row.created_at)) : latest, 0);
  await schedulerFor({ CALL_SCHEDULER }, userId).readInbox(checkedAt, newest);
}

function agreedPlan(tasks: PlanningTask[], date: string, timeZone: string): LadderPlan {
  const plan: LadderPlan = { date, blocks: [], outlooks: [] };
  for (const task of tasks) {
    if (task.status !== "open" || task.completed_at || !task.planned_at || planDateFor(task.planned_at, timeZone) !== date) continue;
    const dueAt = task.due_at ? Date.parse(task.due_at) : null;
    const action = firstReadyAction({ id: task.id, dueAt, actions: actionWorks(task, new Map()) });
    if (!action) continue;
    const taskId = task.id.toLowerCase();
    plan.blocks.push({ taskId, actionId: action.id.toLowerCase(), start: Date.parse(task.planned_at), agreed: true });
    if (dueAt !== null) plan.outlooks.push({ taskId, dueAt, todayMinutes: 0, outlook: "unknown" });
  }
  return plan;
}

export async function loadAgreedPlan(db: Db, timeZone: string, now: number) {
  const date = planDateFor(new Date(now).toISOString(), timeZone);
  const boundary = (day: string) => new Date(planDayStart(day, timeZone)).toISOString();
  const tasks = await listTasks(db, `status=eq.open&planned_at=gte.${boundary(date)}&planned_at=lt.${boundary(addDays(date, 1))}`);
  const plan = agreedPlan(tasks, date, timeZone);
  return plan.blocks.length ? plan : undefined;
}

export async function syncTaskContact(
  db: Db, env: Pick<Env, "TIME_ZONE"> & Partial<Pick<Env, "CALL_SCHEDULER">>, userId: string,
  { checkedAt = Date.now(), changed, tasks }: {
    checkedAt?: number; changed?: PlanningTask | string; tasks?: PlanningTask[];
  } = {},
) {
  if (!env.CALL_SCHEDULER) return;
  const hasPending = typeof changed === "object" ? changed.status !== "done" : Boolean(tasks?.length);
  const pending = hasPending || (await db.select("fm_tasks", "select=status&status=in.(open,inbox)&limit=1", pendingTask)).length > 0;
  const date = planDateFor(new Date(checkedAt).toISOString(), env.TIME_ZONE);
  const taskId = typeof changed === "string" ? changed : changed?.id;
  const rows = tasks ?? (typeof changed === "string" ? [] : changed && [changed]);
  const removed = typeof changed === "string" || (changed && changed.status !== "open");
  const update = rows && { plan: agreedPlan(rows, date, env.TIME_ZONE), taskId: taskId?.toLowerCase(), removed };
  await schedulerFor({ CALL_SCHEDULER: env.CALL_SCHEDULER }, userId).setTaskContact(pending, checkedAt, update);
}
