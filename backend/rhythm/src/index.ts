export type {
  CalendarEvent, ChooserInput, MealClockMinutes, RhythmInput, RhythmPlan, SlotChooser, TaskItem, TaskQuestion,
} from "./types.js";
export { effortRatios, type EffortSample, type TaskLoad } from "./task-estimates.js";
export {
  ACTION_MINUTES, ACTION_PLACES, AI_ASSISTS, ESTIMATE_SOURCES, actionMinutes, demandForLoad, fitToPhase,
  type ActionWork, type Demand,
} from "./action-work.js";
export * from "./day-engine/index.js";
export * from "./capacity/index.js";
export {
  TASK_KINDS, estimateTask, type PhaseWeight, type TaskKind, type TaskKindSpec, type TaskPhaseSpec,
} from "./task-kinds.js";
export { TASK_KIND_TABLE, taskKindSpec } from "./task-kind-table.js";
export {
  BREAK_MINUTES, STEP_MINUTES, capacityFor, isNearDeadline,
  type PlacementReasonKey,
} from "./condition-placement.js";
export {
  DEFAULT_PLACEMENT_HABIT, PLACEMENT_HISTORY_DAYS, TENDENCY_MINUTES, placementHabit,
  type PlacementHabit, type PlacementSample, type PlaceTendency,
} from "./placement-habit.js";
export { conditionDrivers, type AxisKind, type ConditionAxes, type ConditionDrivers } from "./condition-axes.js";
export { addDays, atLocal, iso as localIso, localDate, localMinuteOfDay, PLAN_DAY_START_MINUTE, planDayStart } from "./time.js";
export type { Block, FreeWindow } from "./focus-blocks.js";
export {
  PlanningModelError, parseAvailabilityRule, parseCapacity, parseCheckIn, parseObserved, parsePlanProposal,
  parsePlanningCapacity, parseProposalImpact, parseProposalOperation, parseReasonCode, parseTask, parseWorkBlock,
  type CheckInCapacity, type PlanTaskStatus, type WorkBlockState,
} from "./model.js";
export { buildPlan, planDateFor, dayAvailability, futureWorkday, chooseTaskQuestion, taskQuestionScore } from "./plan.js";
export { planAdjustmentConflicts } from "./adjustments.js";
export { DEFAULT_PROFILE } from "./sleep.js";
export { pendingActions } from "./actions.js";
export { FOCUS_MS, MAX_FOCUS_MINUTES, focusSlots } from "./focus-time.js";
export { withoutInterval } from "./day.js";
export { allocateDeadlines } from "./deadlines.js";
export { NAP_DEBT_MINUTES, napInterval } from "./slots.js";
export { EVIDENCE } from "./evidence.js";
export { openAIChooser } from "./openai.js";

import type { CalendarEvent, RhythmPlan } from "./types.js";

/** Worker の `GET /v1/plan/today` が返す形。予定のタイトルは表示のためだけに返し、保存しない。 */
export interface TodayResponse {
  plan: RhythmPlan;
  events: CalendarEvent[];
}
