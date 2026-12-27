import { focusBreaks, type DayDecision } from "@felsmata/rhythm";
import type { PlacedBlock } from "./day-plan";
import type { PlanWindow } from "./future-days";

export function blocksFor(decision: DayDecision, day: PlanWindow): PlacedBlock[] {
  const blocks = decision.blocks.map(({ start, end, title, taskId, actionId }): PlacedBlock =>
    ({ kind: "focus", start, end, title, taskId, stepId: actionId }));
  for (const pause of focusBreaks(decision, day.free)) blocks.push({ ...pause, kind: "break", title: "休憩" });
  return blocks.sort((a, b) => a.start - b.start);
}
