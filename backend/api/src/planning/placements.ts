import {
  DEFAULT_PLACEMENT_HABIT, demandForLoad, PLACEMENT_HISTORY_DAYS, placementHabit, type PlacementHabit, type PlacementSample,
} from "@felsmata/rhythm";
import { z } from "zod";
import type { DayPlan } from "./day-plan";
import type { Selection } from "./day-questions";
import { loadFor } from "../tasks/action-works";
import { MINUTE, type FutureAssignment } from "./day-projection";
import { taskActions } from "../tasks/task-actions";
import type { Db } from "../db";
import { HttpError } from "../http";
import { placeKind } from "../memory/memory-context";
import { planningNode, taskRow, type PlanningTask } from "../models";
import { logPlacementFailure, logUpstreamStatus } from "../upstream-log";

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
    return { ...DEFAULT_PLACEMENT_HABIT, historyUnavailable: true };
  }
}

const demandRow = planningNode.pick({ id: true, demand_cognitive: true, demand_physical: true });

export async function completedHeavyMinutes(db: Db, tasks: PlanningTask[], habit: PlacementHabit) {
  const { heavySecondsToday: seconds, doneHeavyMinutesToday: total } = habit;
  if (!seconds) return { cognitive: total, physical: total };
  const demand = new Map<string, z.infer<typeof demandRow>>();
  for (const task of tasks) {
    for (const node of task.fm_task_nodes ?? []) if (seconds.has(node.id)) demand.set(node.id, node);
  }
  const missing = [...seconds.keys()].filter(id => !demand.has(id));
  const signal = missing.length ? AbortSignal.timeout(2500) : undefined;
  let unavailable: Set<string> | undefined;
  for (let i = 0; i < missing.length; i += 100) {
    const ids = missing.slice(i, i + 100);
    const nodes = await db.select("fm_task_nodes", `select=id,demand_cognitive,demand_physical&id=in.(${ids.join(",")})`,
      demandRow, signal).catch(() => undefined);
    if (!nodes) {
      unavailable = new Set(missing.slice(i));
      break;
    }
    for (const node of nodes) demand.set(node.id, node);
  }
  const fallback = demandForLoad("heavy");
  let cognitive = 0, physical = 0;
  for (const [id, value] of seconds) {
    if (unavailable?.has(id)) {
      cognitive += value;
      physical += value;
      continue;
    }
    const node = demand.get(id);
    const known = node && (node.demand_cognitive !== null || node.demand_physical !== null);
    if ((known ? node.demand_cognitive : fallback.cognitive) === 3) cognitive += value;
    if ((known ? node.demand_physical : fallback.physical) === 3) physical += value;
  }
  return { cognitive: Math.floor(cognitive / 60), physical: Math.floor(physical / 60) };
}

export interface PlanRecord {
  plan: DayPlan;
  tasks: PlanningTask[];
  assignments?: FutureAssignment[];
  selection?: Selection;
}

export async function recordPlacements(db: Db, { plan, tasks, assignments, selection }: PlanRecord, now: string): Promise<void> {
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
  const starts = new Map(plan.decision.startBy.map(s => [s.taskId, s]));
  const outlooks = plan.decision.outlooks.flatMap(result => {
    const item = open.get(result.taskId);
    if (!item) return [];
    const start = starts.get(result.taskId);
    return [{
      task_id: result.taskId, task_updated_at: item.task.updated_at, remaining_actions: item.actions.length,
      remaining_minutes: result.remainingMinutes, today_minutes: result.todayMinutes, shortage_minutes: result.shortageMinutes,
      outlook: result.outlook, estimated: result.estimated,
      start_by: start?.day ?? null, start_state: start?.state ?? "unknown",
    }];
  });
  const record = {
    p_plan_date: plan.date, p_now: now, p_placements: placements, p_assignments: byDay ?? null, p_outlooks: outlooks,
  };
  const q = plan.decision.question;
  if (q?.taskId && (q.topic === "progress" || q.topic === "shortage")) {
    const progress = selection?.progress;
    const offered = await db.rpc("fm_record_day_decision", {
      ...record, p_question: {
        id: q.id, topic: q.topic, task_id: q.taskId, task_updated_at: open.get(q.taskId)?.task.updated_at,
        action_id: progress?.actionId, asked_state: progress?.state, criterion: progress?.criterion,
      },
    }, z.boolean()).catch(() => {
      logPlacementFailure("placement_record_failed");
      return false;
    });
    if (!offered) delete plan.decision.question;
    return;
  }
  await db.rpc("fm_record_day_decision", record, z.unknown()).catch(() => { logPlacementFailure("placement_record_failed"); });
}
