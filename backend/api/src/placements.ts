import {
  DEFAULT_PLACEMENT_HABIT, PLACEMENT_HISTORY_DAYS, addDays, placementHabit, planDayStart, type PlacementHabit,
} from "@felsmata/rhythm";
import { z } from "zod";
import type { DayPlan } from "./day-plan";
import { stepLoad, taskActions } from "./task-actions";
import type { Db } from "./db";
import { HttpError } from "./http";
import { placeKind } from "./memory-context";
import { conditionRow, STEP_MINUTES, taskRow, type PlanningTask } from "./models";
import { placeSampleKey } from "./place-preferences";
import { logPlacementFailure, logUpstreamStatus } from "./upstream-log";

const instant = z.iso.datetime({ offset: true }).transform(Date.parse);
const placement = z.object({
  plan_date: z.iso.date(), load: taskRow.shape.load, first_placed_at: instant, placed_at: instant,
  outcome: z.enum(["done", "missed"]), done_at: instant.nullable(),
  place_kind: placeKind.nullable(), place_name: z.string().nullable(),
}).transform((row) => ({
  planDate: row.plan_date, load: row.load, firstPlacedAt: row.first_placed_at, placedAt: row.placed_at,
  outcome: row.outcome, doneAt: row.done_at,
  ...(row.place_kind ? { place: placeSampleKey({ kind: row.place_kind, ...(row.place_name ? { name: row.place_name } : {}) }) } : {}),
}));
const focus = z.object({ started_at: instant }).transform(row => ({ startedAt: row.started_at }));
const historyLevel = conditionRow.pick({ day: true, level: true });

export async function loadPlacementHabit(db: Db, date: string, timeZone: string): Promise<PlacementHabit> {
  // 最初の朝の案にも前日の未達を含める。今日の pending は動かさない。
  const closed = await db.update("fm_placements", `plan_date=lt.${date}&outcome=eq.pending`, { outcome: "missed" },
    z.object({ id: z.uuid() }), "id").catch(() => { logPlacementFailure("placement_missed_update_failed"); return null; });
  if (closed === null) return DEFAULT_PLACEMENT_HABIT;

  const from = addDays(date, -PLACEMENT_HISTORY_DAYS);
  const start = (day: string) => new Date(planDayStart(day, timeZone)).toISOString();
  const signal = AbortSignal.timeout(2500);
  try {
    const [placements, focusSessions, levels] = await Promise.all([
      db.selectAll("fm_placements", "select=plan_date,load,first_placed_at,placed_at,outcome,done_at,place_kind,place_name"
        + `&plan_date=gte.${from}&plan_date=lt.${date}&outcome=in.(done,missed)&order=plan_date.desc,id.asc`, placement, signal),
      db.selectAll("fm_focus_sessions", "select=started_at"
        + `&started_at=gte.${start(from)}&started_at=lt.${start(date)}&ended_at=not.is.null&order=started_at.desc`, focus, signal),
      db.select("fm_condition_daily", `select=day,level&day=gte.${from}&day=lt.${date}`, historyLevel, signal),
    ]);
    return placementHabit({ date, timeZone, placements, focusSessions, levels });
  } catch (error) {
    if (!(error instanceof HttpError)) logUpstreamStatus("PostgREST", "placement_history", 0);
    return DEFAULT_PLACEMENT_HABIT;
  }
}

export async function recordPlacements(db: Db, plan: DayPlan, tasks: PlanningTask[], now: string): Promise<void> {
  const placements = plan.blocks.flatMap((block) => {
    if (block.kind !== "focus" || !block.stepId) return [];
    const task = tasks.find((item) => item.id === block.taskId);
    const step = task && taskActions(task).find(item => item.id === block.stepId && !item.provisional);
    // 未分解タスクのブロックには仮の stepId が入る。記録は実在するステップだけに結び付ける。
    if (!task || !step) return [];
    return [{
      task_id: task.id, step_id: step.id,
      load: stepLoad(task, step), placed_at: new Date(block.start).toISOString(),
      ...(block.where ? { place_kind: block.where.kind, ...(block.where.name ? { place_name: block.where.name } : {}) } : {}),
    }];
  });

  const today = { p_plan_date: plan.date, p_now: now, p_placements: placements };
  const assignments = plan.spread?.flatMap(({ taskId, days }) => days
    .filter(({ date }) => date > plan.date)
    .map(({ date, actionCount }) => ({ task_id: taskId, plan_date: date, action_count: actionCount, minutes: actionCount * STEP_MINUTES })));
  const record = assignments === undefined
    ? db.rpc("fm_record_placements", today, z.unknown())
    : db.rpc("fm_replace_day_assignments", { ...today, p_assignments: assignments }, z.unknown());
  await record.catch(() => { logPlacementFailure("placement_record_failed"); });
}
