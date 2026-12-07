import { z } from "zod";
import type { DayPlan } from "./day-plan";
import type { Db } from "./db";
import type { TaskWithSteps } from "./models";

export async function recordPlacements(db: Db, plan: DayPlan, tasks: TaskWithSteps[]): Promise<void> {
  const placements = plan.blocks.flatMap((block) => {
    if (block.kind !== "focus" || !block.stepId) return [];
    const task = tasks.find((item) => item.id === block.taskId);
    // 未分解タスクのブロックには仮の stepId が入る。記録は実在するステップだけに結び付ける。
    if (!task?.fm_task_steps.some((step) => step.id === block.stepId)) return [];
    return [{
      task_id: task.id, step_id: block.stepId, plan_date: plan.date,
      load: task.load, placed_at: new Date(block.start).toISOString(),
    }];
  });

  const writes: Promise<unknown>[] = [db.update(
    "fm_placements", `plan_date=lt.${plan.date}&outcome=eq.pending`, { outcome: "missed" }, z.object({ id: z.uuid() }),
  )];
  if (placements.length > 0) {
    writes.push(db.rpc("fm_record_placements", { p_placements: placements }, z.unknown()));
  }
  // どちらかの記録に失敗しても、もう一方の書き込みと本人への計画の応答は続ける。
  await Promise.allSettled(writes);
}
