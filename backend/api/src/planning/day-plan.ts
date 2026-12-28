import {
  DEFAULT_PROFILE, localIso, needOf, NAP_DEBT_MINUTES, napInterval, STEP_MINUTES, summarizeCapacity,
  withoutInterval, type Block, type ConditionAxes, type DayDecision, type EngineInput, type EngineTask, type FreeWindow, type MealClockMinutes,
  type CapacitySignals, type LegacyCapacityInput, type PlacementHabit, type PlacementReasonKey, type Projection, type TentativeStart,
} from "@felsmata/rhythm";
import { loadFor } from "../tasks/action-works";
import { callSlotDay, type CallSlotContext } from "../calls/call-slots";
import { restForecast, type RestForecast } from "../calls/call-rest-forecast";
import { blocksFor } from "./pomodoro";
import { MINUTE, prepareDay, projectDays, type FutureAssignment } from "./day-projection";
import { deadlineRisks, type DeadlineRisk } from "./deadline-risk";
import { chooseQuestion, type Question, type QuestionState, type Selection } from "./day-questions";
import { actionProgress, type ActionProgress, type latestProgress } from "./progress-history";
import type { PlanWindow } from "./future-days";
import type { BusyInterval, ConditionLevel, ProfileRow, SleepNight, PlanningTask } from "../models";
import { commonTimes, intersect, timeBandsFor, type Bands, type TimePreference } from "./time-preferences";
import {
  placeOf, type BlockPlace, type PlacePreference, type PlaceTag,
} from "./place-preferences";

/** 抑える日の集中と休憩。画面はこれを見て案内する。 */
export interface Pacing {
  eased: boolean;
  maxFocusBlocks: number;
  breakMinutes: number;
  longBreakMinutes: number;
  longBreakEvery: number;
}

export interface SpreadItem {
  taskId: string;
  dueAt: string;
  remainingActions: number;
  todayActions: number;
  unplacedActions: number;
  remainingMinutes: number;
  days: { date: string; actionCount: number; minutes: number;
    steps?: { actionId: string; minutes: number; continued: boolean }[] }[];
  unplacedMinutes: number;
  horizonComplete: boolean;
}

/** `where` は場所が分かる空きに置いたときだけ付く。 */
export type PlacedBlock = Block & { where?: BlockPlace };
export type PlacedEvent = BusyInterval & { place?: PlaceTag };
export interface PlaceStay extends PlaceTag { start: string; end: string }

export interface DayPlan {
  decision: Omit<DayDecision, "capacity"> & { question?: Question; progress?: ActionProgress[] };
  capacity?: ReturnType<typeof summarizeCapacity>;
  date: string;
  level: ConditionLevel;
  hasConditionToday?: boolean;
  /** 今日の目安があるときだけ付く、軸ごとの段階。 */
  axes?: ConditionAxes;
  reasonKey?: PlacementReasonKey;
  blocks: PlacedBlock[];
  actionCount: number;
  nextAction: { taskId: string; nodeId: string; title: string; start: number } | null;
  events: PlacedEvent[];
  windDownAt: string;
  bedtimeAt: string;
  sleepDebtMinutes: number;
  proposedRest?: { start: string; end: string };
  pacing: Pacing;
  /** `future` を渡したときだけ付く。 */
  spread?: SpreadItem[];
}

export interface CallPlanContext {
  progressAnswer?: ReturnType<typeof latestProgress>;
  ifResting?: ReadonlyMap<string, RestForecast>;
  slotContext: CallSlotContext;
  deadlineRisks: DeadlineRisk[];
  pausedTasks?: ReadonlySet<string>;
}

export interface DayPlanInput {
  now: string;
  timeZone: string;
  profile: ProfileRow;
  events: PlacedEvent[];
  /** 端末が伝えた、空き時間に本人がいる場所。座標は受け取らない。 */
  places?: PlaceStay[];
  sleep: SleepNight[];
  capacity?: CapacitySignals;
  rest?: LegacyCapacityInput["rest"];
  dayStart?: string;
  tiredAt?: string;
  lighterUntil?: string;
  declined?: { actionId: string; until: string }[];
  ratios?: ReadonlyMap<string, number>;
  doneMinutesToday?: number;
  doneHeavyMinutesToday?: number | EngineInput["doneHeavyMinutesToday"];
  offerRest?: boolean;
  meals?: MealClockMinutes;
  prepMinutes?: number;
  tasks: PlanningTask[];
  teamTaskIds?: ReadonlySet<string>;
  questions?: QuestionState;
  previousStarts?: ReadonlyMap<string, TentativeStart[]>;
  level?: ConditionLevel | null;
  score?: number | null;
  axes?: ConditionAxes | null;
  easeForNow?: boolean;
  habit?: PlacementHabit;
  timePreferences?: readonly TimePreference[];
  placePreferences?: readonly PlacePreference[];
  /** 端末が「今日は抑える」と伝えたときだけ true。理由は受け取らず、保存もしない。 */
  easeToday?: boolean;
  /** 明日から `through` までの予定。あるときだけ、締切までの配分を先の日の空きに広げる。 */
  future?: { through: string; busy: BusyInterval[]; calendarChecked?: boolean };
}

const BREAK_MINUTES = 10;

function reasonFor(decision: DayDecision, tasks: EngineTask[], placed: PlacedBlock[], free: FreeWindow[], time: Bands, place: Bands): PlacementReasonKey | undefined {
  const { blocks } = decision;
  if (blocks.some(b => !b.agreed && b.reasons.some(r => r.kind === "over_avoid"))) return "deadline_over_avoid";
  for (const block of blocks) {
    if (block.agreed) continue;
    const load = loadFor[block.need];
    const fits = (w: FreeWindow) => w.start <= block.start && block.end <= w.end;
    if (time[load].suits.some(fits)) return load === "heavy" ? "time_suits_heavy" : load === "light" ? "time_suits_light" : "time_suits";
    if (place[load].suits.some(fits)) return load === "heavy" ? "place_suits_heavy" : load === "light" ? "place_suits_light" : "place_suits";
  }
  for (const block of blocks) {
    if (block.agreed || !placed.some(p => p.start === block.start && p.where?.reason === "record_suits")) continue;
    return block.need === 3 ? "place_suits_heavy" : block.need === 1 ? "place_suits_light" : "place_suits";
  }
  for (const task of tasks) {
    const action = task.actions[0];
    if (!action || blocks.some(b => b.agreed && b.actionId === action.id)) continue;
    const load = loadFor[needOf(action)];
    if (intersect(free, time[load].avoid).length) return "time_avoid";
    if (intersect(free, place[load].avoid).length) return "place_avoid";
  }
}

function proposeRest(input: DayPlanInput, day: PlanWindow, free: FreeWindow[]): DayPlan["proposedRest"] {
  if (!input.offerRest && !day.capacity.basis.includes("sleep_short") && day.debt < NAP_DEBT_MINUTES) return;
  for (const window of free) {
    const interval = napInterval({ now: input.now, date: day.date, timeZone: input.timeZone, profile: DEFAULT_PROFILE },
      [window.start, window.end]);
    if (interval) return { start: localIso(interval[0], input.timeZone), end: localIso(interval[1], input.timeZone) };
  }
}

function availability(day: PlanWindow, time: Bands, place?: Bands) {
  const avoid = [...commonTimes(time, "avoid"), ...place ? commonTimes(place, "avoid") : []];
  return avoid.reduce(withoutInterval, day.free);
}

export type CallProjection = Projection & { engine: EngineInput };
export type BuiltDayPlan = DayPlan & CallPlanContext & {
  assignments?: FutureAssignment[];
  selection?: Selection;
  callProjection?: CallProjection;
};

function remediesFor(decision: DayDecision) {
  if (decision.capacity.source === "legacy") return;
  for (const row of decision.outlooks) {
    const alternatives = decision.alternatives.filter(a => a.taskId === row.taskId);
    row.remedies = (["prep", "move", "split", "ask"] as const)
      .filter(kind => alternatives.some(a => a.kind === (kind === "ask" ? "deadline" : kind)));
  }
}

export function buildDayPlan(input: DayPlanInput, purpose: "plan" | "call" = "plan"): Promise<BuiltDayPlan> {
  const { timeZone } = input;
  const now = Date.parse(input.now);
  const prepared = prepareDay(input);
  const { today, future, spans, open, tasks, timeBands, place } = prepared;
  const { date } = today;
  const { decision, futureDecisions, tomorrow, spread, assignments, tested } = projectDays(input, prepared);
  remediesFor(decision);
  const progress = actionProgress(input, decision);
  const selection = input.questions && chooseQuestion(input, { ...prepared, tested }, decision, input.questions,
    purpose === "plan" ? progress : undefined);
  const { next } = decision;
  const selected = "block" in next ? next.block : undefined;
  const nextAction = selected
    ? { taskId: selected.taskId, nodeId: selected.actionId, title: selected.title, start: selected.start } : null;
  const blocks = blocksFor(decision, today);
  const loads = new Map(decision.blocks.map(b => [b.actionId, loadFor[b.need]]));
  for (const block of blocks) {
    const load = block.stepId && loads.get(block.stepId);
    const where = load && placeOf(block, load, spans, place, input.habit?.places);
    if (where) block.where = where;
  }
  const free = blocks.reduce<FreeWindow[]>(withoutInterval, availability(today, timeBands, place));
  const minutes = selected ? (selected.end - selected.start) / MINUTE : STEP_MINUTES;
  const bedtimeAt = localIso(today.bedtime, timeZone);
  const slots = callSlotDay({
    date, timeZone, now: next.kind === "rest" ? next.until : now, bedtimeAt, free, blocks, minutes, events: input.events,
    remainingMinutes: decision.limitMinutes - decision.usedMinutes, breakMinutes: BREAK_MINUTES,
  });
  const slotContext: CallSlotContext = { timeZone, days: [slots] };
  const later = future[0];
  if (later && tomorrow && input.future && input.future.calendarChecked !== false) {
    const time = timeBandsFor(later.date, timeZone, input.timePreferences);
    const fixed = { ...tomorrow, blocks: tomorrow.blocks.filter(b => b.agreed) };
    const reserved = blocksFor(fixed, later);
    const booked = fixed.blocks.reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0);
    const candidate = !selected && tomorrow.blocks.find(b => !b.agreed);
    slotContext.days.push(callSlotDay({
      date: later.date, timeZone, now, bedtimeAt: localIso(later.bedtime, timeZone), events: input.future.busy,
      free: reserved.reduce<FreeWindow[]>(withoutInterval, availability(later, time)), blocks: reserved,
      remainingMinutes: tomorrow.limitMinutes - booked, minutes: candidate ? (candidate.end - candidate.start) / MINUTE : minutes,
      breakMinutes: BREAK_MINUTES,
    }));
  }
  const proposedRest = proposeRest(input, today, free);
  const { capacity, ...publicDecision } = decision;
  const hasConditionToday = !input.capacity && input.level != null && Number.isFinite(input.score);
  const reasonKey = reasonFor(decision, tasks, blocks, today.free.filter(w => w.end > now), timeBands, place);
  return Promise.resolve({
    date, decision: { ...publicDecision, progress, ...(selection ? { question: selection.question } : {}) },
    ...(input.capacity ? { capacity: summarizeCapacity(capacity) } : {}),
    ...(selection ? { selection } : {}),
    blocks, nextAction, actionCount: new Set(decision.blocks.map(b => b.actionId)).size,
    level: hasConditionToday && input.level ? input.level : "steady", hasConditionToday,
    ...(hasConditionToday && input.axes ? { axes: input.axes } : {}),
    ...(reasonKey ? { reasonKey } : {}),
    events: input.events, windDownAt: localIso(today.windDown, timeZone), bedtimeAt, sleepDebtMinutes: today.debt,
    ...(proposedRest ? { proposedRest } : {}),
    pacing: {
      eased: input.capacity ? input.capacity.ease === true : !input.rest && input.easeToday === true,
      maxFocusBlocks: decision.blocks.length + slots.remainingFocusBlocks,
      breakMinutes: BREAK_MINUTES, longBreakEvery: 2, longBreakMinutes: BREAK_MINUTES,
    },
    ...(input.future ? { spread, assignments } : {}),
    deadlineRisks: deadlineRisks(open, decision, spread, date, now, timeZone),
    ...(purpose === "call" ? {
      ifResting: restForecast(input, prepared, decision),
      callProjection: { engine: prepared.engine, decision, futureDecisions },
    } : {}),
    ...(prepared.paused.size ? { pausedTasks: prepared.paused } : {}),
    slotContext,
  });
}
