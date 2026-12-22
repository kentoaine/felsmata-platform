import { planningDays } from "./bands.js";
import { spent } from "./deadlines.js";
import { nextFor } from "./next.js";
import { outlooksFor } from "./outlooks.js";
import { heldActions, placeDay } from "./placement.js";
import type { DayDecision, EngineInput, Placed } from "./types.js";

export function decideDay(input: EngineInput): DayDecision {
  const days = planningDays(input);
  let lighterThan: Placed | undefined;
  if (input.ease.lighterUntil !== undefined && input.ease.lighterUntil > input.now) {
    const ease = { ...input.ease };
    delete ease.lighterUntil;
    const reference = nextFor(placeDay({ ...input, ease }, days));
    if ("block" in reference) lighterThan = reference.block;
  }
  const plan = placeDay(input, days, lighterThan);
  const { blocks, conflicts } = plan;
  const held = heldActions(plan);
  return {
    blocks, next: nextFor(plan), bands: days.today.bands, restKnown: days.today.rest !== "unknown",
    outlooks: outlooksFor(plan, held), held, conflicts, limitMinutes: Math.floor(days.today.limit),
    usedMinutes: input.doneMinutesToday + spent(blocks).total,
  };
}
