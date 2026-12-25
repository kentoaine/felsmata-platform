import {
  DEFAULT_PLACEMENT_HABIT, PLACEMENT_HISTORY_DAYS, placementHabit, type PlacementHabit, type PlacementSample,
} from "@felsmata/rhythm";
import { z } from "zod";
import type { DayPlan } from "./day-plan";
import { loadFor } from "./action-works";
import { MINUTE, type FutureAssignment } from "./day-projection";
import { taskActions } from "./task-actions";
import type { Db } from "./db";
import { HttpError } from "./http";
import { placeKind } from "./memory-context";
import { taskRow, type PlanningTask } from "./models";
import { logPlacementFailure, logUpstreamStatus } from "./upstream-log";

const sample = z.object({
  task_id: z.uuid(), action_id: z.uuid(), at: z.iso.datetime({ offset: true }).transform(Date.parse),
  kind: z.enum(["started", "completed", "not_now", "lighter"]), load: taskRow.shape.load,
  reason: z.enum(["no_time", "wrong_place", "not_feeling"]).nullable(),
  place_kind: placeKind.nullable(), active_seconds: z.int().nonnegative().nullable(),
  undated: z.boolean().optional(),
}).transform((row): PlacementSample => ({
  taskId: row.task_id, actionId: row.action_id, at: row.at, load: row.load, kind: row.kind,
  reason: row.reason ?? undefined, place: row.place_kind ?? undefined, activeSeconds: row.active_seconds ?? undefined,
  undated: row.undated,
}));

export async function loadPlacementHabit(db: Db, now: number, timeZone: string): Promise<PlacementHabit> {
  const since = new Date(now - PLACEMENT_HISTORY_DAYS * 86400000).toISOString();
  try {
    const samples = await db.selectAll("fm_action_history", "select=task_id,action_id,at,kind,load,reason,place_kind,active_seconds,undated"
      + `&at=gt.${since}&at=lte.${new Date(now).toISOString()}&order=at.desc,id.asc`, sample, AbortSignal.timeout(2500));
    return placementHabit({ now, timeZone, samples });
  } catch (error) {
    if (!(error instanceof HttpError)) logUpstreamStatus("PostgREST", "placement_history", 0);
    return DEFAULT_PLACEMENT_HABIT;
  }
}

export interface PlanRecord {
  plan: DayPlan;
  tasks: PlanningTask[];
  assignments?: FutureAssignment[];
}

export async function recordPlacements(db: Db, { plan, tasks, assignments }: PlanRecord, now: string): Promise<void> {
  const open = new Map(tasks.map(task => [task.id, { task, actions: taskActions(task) }]));
  const locations = new Map(plan.blocks.filter(b => b.where).map(b => [b.start, b.where?.kind]));
  const placements = plan.decision.blocks.flatMap(block => {
    const action = open.get(block.taskId)?.actions.find(a => a.id === block.actionId);
    if (!action || action.provisional) return [];
    return [{
      task_id: block.taskId, step_id: block.actionId, part_index: block.part.index,
      planned_minutes: (block.end - block.start) / MINUTE, agreed: block.agreed, load: loadFor[block.need],
      placed_at: new Date(block.start).toISOString(), place_kind: locations.get(block.start),
    }];
  });
  const byDay = assignments?.map(({ taskId, day, actions }) => ({
    task_id: taskId, plan_date: day.date, action_count: day.actionCount, minutes: day.minutes,
    actions: actions.map(({ actionId, start }) => ({ action_id: actionId, starts_at: new Date(start).toISOString() })),
  }));
  const outlooks = plan.decision.outlooks.flatMap(result => {
    const item = open.get(result.taskId);
    if (!item) return [];
    return [{
      task_id: result.taskId, task_updated_at: item.task.updated_at, remaining_actions: item.actions.length,
      remaining_minutes: result.remainingMinutes, today_minutes: result.todayMinutes, shortage_minutes: result.shortageMinutes,
      outlook: result.outlook, estimated: result.estimated,
    }];
  });
  await db.rpc("fm_record_day_decision", {
    p_plan_date: plan.date, p_now: now, p_placements: placements, p_assignments: byDay ?? null, p_outlooks: outlooks,
  }, z.unknown()).catch(() => { logPlacementFailure("placement_record_failed"); });
}
