import { z } from "zod";
import { stepLoad, type DayPlan } from "./day-plan";
import type { Db } from "./db";
import type { TaskWithSteps } from "./models";
import { logPlacementFailure } from "./upstream-log";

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
  await Promise.all([
    db.update(
      "fm_placements", `plan_date=lt.${plan.date}&outcome=eq.pending`, { outcome: "missed" }, z.object({ id: z.uuid() }),
    ).catch(() => { logPlacementFailure("placement_missed_update_failed"); }),
    record.catch(() => { logPlacementFailure("placement_record_failed"); }),
  ]);
}
