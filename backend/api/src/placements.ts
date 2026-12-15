import {
  DEFAULT_PLACEMENT_HABIT, PLACEMENT_HISTORY_DAYS, addDays, placementHabit, planDayStart, type PlacementHabit,
} from "@felsmata/rhythm";
import { z } from "zod";
import { stepLoad, type DayPlan } from "./day-plan";
import type { Db } from "./db";
import { HttpError } from "./http";
import { conditionRow, taskRow, type TaskWithSteps } from "./models";
import { logPlacementFailure, logUpstreamStatus } from "./upstream-log";

const instant = z.iso.datetime({ offset: true }).transform(Date.parse);
const placement = z.object({
  plan_date: z.iso.date(), load: taskRow.shape.load, first_placed_at: instant, placed_at: instant,
  outcome: z.enum(["done", "missed"]), done_at: instant.nullable(),
}).transform((row) => ({
  planDate: row.plan_date, load: row.load, firstPlacedAt: row.first_placed_at, placedAt: row.placed_at,
  outcome: row.outcome, doneAt: row.done_at,
}));
const focus = z.object({
  started_at: instant, ended_at: instant, planned_minutes: z.int(), paused_seconds: z.int().nullable(),
}).transform((row) => ({
  startedAt: row.started_at, endedAt: row.ended_at, plannedMinutes: row.planned_minutes, pausedSeconds: row.paused_seconds,
}));
const historyLevel = conditionRow.pick({ day: true, level: true });
const PAGE_SIZE = 500;

async function historyRows<S extends z.ZodType>(
  db: Db, table: "fm_placements" | "fm_focus_sessions", query: string, schema: S, signal: AbortSignal,
) {
  const result: z.infer<S>[] = [];
  for (;;) {
    const page = await db.select(table, `${query}&limit=${String(PAGE_SIZE)}&offset=${String(result.length)}`, schema, signal);
    result.push(...page);
    if (page.length < PAGE_SIZE) return result;
  }
}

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
      historyRows(db, "fm_placements", "select=plan_date,load,first_placed_at,placed_at,outcome,done_at"
        + `&plan_date=gte.${from}&plan_date=lt.${date}&outcome=in.(done,missed)&order=plan_date.desc,id.asc`, placement, signal),
      historyRows(db, "fm_focus_sessions", "select=started_at,ended_at,planned_minutes,paused_seconds"
        + `&started_at=gte.${start(from)}&started_at=lt.${start(date)}&ended_at=not.is.null&order=started_at.desc`, focus, signal),
      db.select("fm_condition_daily", `select=day,level&day=gte.${from}&day=lt.${date}`, historyLevel, signal),
    ]);
    return placementHabit({ date, timeZone, placements, focusSessions, levels });
  } catch (error) {
    if (!(error instanceof HttpError)) logUpstreamStatus("PostgREST", "placement_history", 0);
    return DEFAULT_PLACEMENT_HABIT;
  }
}

export async function recordPlacements(db: Db, plan: DayPlan, tasks: TaskWithSteps[], now: string): Promise<void> {
  const placements = plan.blocks.flatMap((block) => {
    if (block.kind !== "focus" || !block.stepId) return [];
    const task = tasks.find((item) => item.id === block.taskId);
    const step = task?.fm_task_steps.find((item) => item.id === block.stepId);
    // 未分解タスクのブロックには仮の stepId が入る。記録は実在するステップだけに結び付ける。
    if (!task || !step) return [];
    return [{
      task_id: task.id, step_id: step.id,
      load: stepLoad(task, step), placed_at: new Date(block.start).toISOString(),
    }];
  });

  const today = { p_plan_date: plan.date, p_now: now, p_placements: placements };
  const assignments = plan.spread?.flatMap(({ taskId, days }) => days
    .filter(({ date }) => date > plan.date)
    .map(({ date, minutes }) => ({ task_id: taskId, plan_date: date, minutes })));
  const record = assignments === undefined
    ? db.rpc("fm_record_placements", today, z.unknown())
    : db.rpc("fm_replace_day_assignments", { ...today, p_assignments: assignments }, z.unknown());
  await record.catch(() => { logPlacementFailure("placement_record_failed"); });
}
