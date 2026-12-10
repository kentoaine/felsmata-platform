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

  await Promise.all([
    db.update(
      "fm_placements", `plan_date=lt.${plan.date}&outcome=eq.pending`, { outcome: "missed" }, z.object({ id: z.uuid() }),
    ).catch(() => { logPlacementFailure("placement_missed_update_failed"); }),
    db.rpc("fm_record_placements", { p_plan_date: plan.date, p_now: now, p_placements: placements }, z.unknown())
      .catch(() => { logPlacementFailure("placement_record_failed"); }),
  ]);
}
