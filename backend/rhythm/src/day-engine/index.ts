import { planningDays } from "./bands.js";
import { spent } from "./deadlines.js";
import { nextFor } from "./next.js";
import { heldActions, placeDay } from "./placement.js";
import type { DayDecision, EngineInput } from "./types.js";

export function decideDay(input: EngineInput): DayDecision {
  const days = planningDays(input);
  let lighterThan;
  if (input.ease.lighterUntil !== undefined && input.ease.lighterUntil > input.now) {
    const ease = { ...input.ease };
    delete ease.lighterUntil;
    const reference = nextFor(placeDay({ ...input, ease }, days));
    if ("block" in reference) lighterThan = reference.block;
  }
  const plan = placeDay(input, days, lighterThan);
  const { blocks, conflicts, due } = plan;
  return {
    blocks, next: nextFor(plan), bands: days.today.bands, restKnown: days.today.rest !== "unknown",
    outlooks: due.map(({ summary }) => ({
      ...summary, todayMinutes: spent(blocks.filter(b => b.taskId === summary.taskId)).total,
      remedies: summary.shortageMinutes > 0 ? ["ask"] : [],
    })),
    held: heldActions(plan), conflicts, limitMinutes: Math.floor(days.today.limit),
    usedMinutes: input.doneMinutesToday + spent(blocks).total,
  };
}
