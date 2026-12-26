import { firstPieceMinutes, firstReadyAction, planDateFor, type EngineInput, type EngineTask } from "@felsmata/rhythm";
import type { PlanningTask } from "../models";

export function agreedBlocks(tasks: EngineTask[], open: PlanningTask[], date: string, timeZone: string, now: number): EngineInput["agreed"] {
  const starts = new Map(open.map(task => [task.id, task.planned_at]));
  return tasks.flatMap(task => {
    const at = starts.get(task.id);
    if (!at || planDateFor(at, timeZone) !== date) return [];
    const action = firstReadyAction(task);
    if (!action) return [];
    const start = Date.parse(at);
    const minutes = firstPieceMinutes(action);
    if (start + minutes * 60_000 <= now) return [];
    return [{ actionId: action.id, start, minutes, startOnly: true }];
  });
}
