import { planDayStart } from "../time.js";
import { planningDays, type PlanningDays } from "./bands.js";
import { spent } from "./deadlines.js";
import { nextFor } from "./next.js";
import { outlooksFor } from "./outlooks.js";
import { heldActions, placeDay } from "./placement.js";
import type { DayDecision, EngineInput, Placed } from "./types.js";

export function decideDay(input: EngineInput): DayDecision {
  return decide(input, planningDays(input));
}

/** 同じ計画内で先の日を試算するときは、日ごとの余力と空き時間を一度だけ求める。 */
export function projectSchedule(input: EngineInput) {
  const days = planningDays(input);
  const decision = decide(input, days);
  function forecast(index: number, work: Pick<EngineInput, "tasks" | "agreed" | "times">): DayDecision {
    const window = input.days[index + 1];
    const today = days.future[index];
    if (!window || !today) throw new RangeError("見通しの範囲外です");
    const future = days.future.slice(index + 1);
    const date = window.date;
    return decide({
      ...work, date, timeZone: input.timeZone, now: planDayStart(date, input.timeZone), days: input.days.slice(index + 1),
      declined: input.declined, ease: {}, horizonComplete: input.horizonComplete,
      doneMinutesToday: 0, doneHeavyMinutesToday: 0,
    }, { today, future, hopeful: days.hopeful.slice(index + 1) });
  }
  return { decision, forecast };
}

function decide(input: EngineInput, days: PlanningDays): DayDecision {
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
