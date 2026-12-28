import type { ActionPlace, ActionWork, Demand } from "../action-work.js";
import type { Capacity } from "../capacity/index.js";
import type { FreeWindow } from "../focus-blocks.js";
import type { PlacementHabit } from "../placement-habit.js";

export type Band = 0 | Demand;

export interface TentativeStart {
  actionId: string;
  partIndex: number;
  start: number;
}

export interface DayWindow {
  date: string;
  free: FreeWindow[];
  freeMinutes: number;
  windDown: number;
  bedtime?: number;
  dayStart: number;
  capacity: Capacity;
  agreed?: EngineInput["agreed"];
  previous?: TentativeStart[];
  times?: EngineInput["times"];
}

export type PendingAction = ActionWork & { continued?: boolean };

export interface EngineTask {
  id: string;
  dueAt: number | null;
  workUntil?: number;
  notBefore?: number;
  started?: boolean;
  horizonComplete?: boolean;
  teamLinked?: boolean;
  actions: PendingAction[];
}

export interface EngineInput {
  now: number;
  timeZone: string;
  date: string;
  days: DayWindow[];
  tasks: EngineTask[];
  targetToday?: { taskId: string; minutes: number; step?: FreeWindow & { actionId: string } };
  calendarChecked?: boolean;
  preparationAllowed?: boolean;
  agreed: { actionId: string; start: number; minutes: number; startOnly?: boolean }[];
  places?: (FreeWindow & { kind: ActionPlace | "other" })[];
  doneMinutesToday: number;
  doneHeavyMinutesToday: { cognitive: number; physical: number };
  undatedToday?: PlacementHabit["undatedToday"];
  times: Partial<Record<Demand, {
    suits: (FreeWindow & { source?: "time" | "place" })[];
    avoid: FreeWindow[];
    tendencies?: (FreeWindow & { source: "time" | "place"; weight: number })[];
  }>>;
  declined: { actionId: string; until: number }[];
  ease: { tiredAt?: number; lighterUntil?: number };
  horizonComplete: boolean;
}

export type Reason =
  | { kind: "due_soon"; dueAt: number }
  | { kind: "fits_gap"; minutes: number }
  | { kind: "start_today" | "must_today" | "agreed" | "short_rest" | "unknown_rest" | "suits_time" | "suits_place" | "over_avoid" | "starter" };

export interface Placed extends FreeWindow {
  actionId: string;
  taskId: string;
  title: string;
  part: { index: number; more: boolean };
  need: Demand;
  reasons: Reason[];
  agreed: boolean;
  starter: boolean;
}

export type Next =
  | { kind: "start" | "wait"; block: Placed }
  | { kind: "rest"; until: number }
  | { kind: "wind_down" | "clear" };

export type Remedy = "prep" | "move" | "split" | "ask";

export type StartBy = { taskId: string } & (
  | { state: "today" | "ahead"; day: string }
  | { state: "started" | "unknown"; day: null }
);

export interface Outlook {
  taskId: string;
  dueAt: number;
  outlook: "ok" | "tight" | "short" | "overdue" | "unknown";
  remainingMinutes: number;
  todayMinutes: number;
  shortageMinutes: number;
  estimated: boolean;
  remedies: Remedy[];
}

/** 締切が同じタスクの優先順は入力順。予定日と中間期限は工程の完了日で、分割した作業はそれ以前に始める。未完なら予定日は null。
 * タスクに不足があれば全工程の余裕は0日。期限は予定日、未完の工程は作業期限とする。 */
export interface Milestone {
  taskId: string;
  goalId: string;
  plannedDay: string | null;
  latestDay: string;
  slackDays: number;
}

type Adjustment =
  | { kind: "earlier"; minutesToday: number }
  | { kind: "place"; toPlace: string; minutesToday: number }
  | { kind: "scope"; dropIds: string[] }
  | { kind: "deadline"; extendDays: number }
  | { kind: "prep" | "split" | "move" | "team" };

export type Alternative = Adjustment & { taskId: string; resolves: boolean; shortageAfter: number };
export type PlanChange = { taskId: string } & (Adjustment | { kind: "decline"; actionId?: string; until?: number });

export interface DayDecision {
  capacity: Capacity;
  movedTentativeBlocks: number;
  startBy: StartBy[];
  incompleteStartByTaskIds?: string[];
  milestones: Milestone[];
  alternatives: Alternative[];
  /** 探索の上限に達したときだけ、途中のタスクと未探索のタスクを締切順・同点は入力順で返す。 */
  incompleteAlternativeTaskIds?: string[];
  blocks: Placed[];
  next: Next;
  bands: (FreeWindow & { band: Band })[];
  restKnown: boolean;
  outlooks: Outlook[];
  held: { taskId: string; actionId: string; why: "needs_breakdown" | "declined" | "waits_previous" | "no_room" }[];
  conflicts: { actionId: string; start: number }[];
  breakdownSuggestions?: { taskId: string; actionId: string }[];
  limitMinutes: number;
  usedMinutes: number;
}

export interface Projection {
  decision: DayDecision;
  futureDecisions: readonly DayDecision[];
}
