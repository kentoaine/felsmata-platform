import type { DayPlan, Pacing } from "../../src/planning/day-plan";

/** 抑える日でないときの、段階が steady の集中と休憩。 */
export const usualPacing: Pacing = { eased: false, maxFocusBlocks: 10, breakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 };

export const emptyDecision: DayPlan["decision"] = {
  blocks: [], next: { kind: "clear" }, bands: [], restKnown: false, outlooks: [], milestones: [], alternatives: [], startBy: [],
  held: [], conflicts: [], limitMinutes: 0, usedMinutes: 0, movedTentativeBlocks: 0,
};
