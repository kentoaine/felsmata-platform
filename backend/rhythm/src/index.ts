export * from "./types.js";
export { cognitiveLoad, effortRatios, type EffortSample, type TaskLoad } from "./task-estimates.js";
export {
  ACTION_MINUTES, ACTION_PLACES, AI_ASSISTS, ESTIMATE_SOURCES, actionMinutes, demandForLoad, fitToPhase,
  type ActionDemand, type ActionPlace, type ActionWork, type AiAssist, type Demand, type EstimateSource,
} from "./action-work.js";
export * from "./day-engine/index.js";
export {
  MAX_TASK_MINUTES, TASK_KINDS, estimateTask, planSteps, splitPhaseMinutes,
  type PhaseWeight, type TaskEstimate, type TaskKind, type TaskKindSpec, type TaskPhaseSpec,
} from "./task-kinds.js";
export { TASK_KIND_TABLE, taskKindSpec } from "./task-kind-table.js";
export {
  BREAK_MINUTES, STEP_MINUTES, capacityFor, isHeavyDeferred, isHeavyPromoted, isNearDeadline, orderForCondition,
  type PlacementCapacity, type PlacementLevel, type PlacementReasonKey,
} from "./condition-placement.js";
export {
  DEFAULT_PLACEMENT_HABIT, PLACEMENT_HISTORY_DAYS, placementHabit,
  type DayLevel, type FocusSample, type PlacementHabit, type PlacementHabitInput, type PlacementSample, type PlaceTendency,
} from "./placement-habit.js";
export { AXIS_ORDER, conditionDrivers, type AxisBand, type AxisKind, type ConditionAxes, type ConditionDrivers } from "./condition-axes.js";
export { addDays, atLocal, calendarDaysBetween, durationJa, iso as localIso, localDate, localMinuteOfDay, PLAN_DAY_START_MINUTE, planDayStart } from "./time.js";
export { placeBlocks, withFocusBreaks, type Block, type FocusWindows, type FreeWindow, type PendingStep } from "./focus-blocks.js";
export * from "./model.js";
export {
  conditionCapacity, type ConditionBasis, type ConditionCapacity, type ConditionInput, type ConditionMissing, type ConditionSignals,
} from "./condition.js";
export type { ProtectedDay, ProtectionPolicy } from "./protection.js";
export type { LoadAssessment, LoadCheckpoint, LoadLevel } from "./overload.js";
export type { ButchingCandidate } from "./butching.js";
export type { LifeDefense, ProtectedBlock } from "./defense.js";
export { buildPlan, planDateFor, futureWorkday, chooseTaskQuestion, taskQuestionScore } from "./plan.js";
export { planAdjustmentConflicts } from "./adjustments.js";
export { planChanges } from "./plan-changes.js";
export { delayedTaskProposals, estimateThroughput, type DelayedTaskProposal, type ThroughputEstimate } from "./planning-history.js";
export { DEFAULT_PROFILE, MIN_SLEEP_NEED_MINUTES, sleepWindow } from "./sleep.js";
export { nextAction, pendingActions } from "./actions.js";
export { FOCUS_MS, MAX_FOCUS_MINUTES, focusSlots, breakAfter } from "./focus-time.js";
export { withoutInterval } from "./day.js";
export { allocateDeadlines } from "./deadlines.js";
export { NAP_DEBT_MINUTES, napInterval } from "./slots.js";
export { weatherFreshness, sleepFreshness } from "./freshness.js";
export { EVIDENCE } from "./evidence.js";
export { openAIChooser, type OpenAIChooserOptions } from "./openai.js";

import type { CalendarEvent, RhythmPlan } from "./types.js";

/** Worker の `GET /v1/plan/today` が返す形。予定のタイトルは表示のためだけに返し、保存しない。 */
export interface TodayResponse {
  plan: RhythmPlan;
  events: CalendarEvent[];
}
