import {
  DEFAULT_PROFILE, localIso, needOf, NAP_DEBT_MINUTES, napInterval, planDateFor, STEP_MINUTES, taskQuestionsFor,
  withoutInterval, type Block, type ConditionAxes, type DayDecision, type EngineTask, type FreeWindow, type MealClockMinutes,
  type PlacementHabit, type PlacementReasonKey, type Rest, type TaskQuestion,
} from "@felsmata/rhythm";
import { loadFor } from "./action-works";
import { callSlotDay, type CallSlotContext } from "./call-slots";
import { blocksFor } from "./pomodoro";
import { MINUTE, projectDays, type FutureAssignment } from "./day-projection";
import { deadlineRisks, type DeadlineRisk } from "./deadline-risk";
import { futureAvailabilityFor, planningWindow, type PlanWindow } from "./future-days";
import type { BusyInterval, ConditionLevel, ProfileRow, SleepNight, PlanningTask } from "./models";
import { hasCountUnit } from "./task-kind-text";
import { isTaskKind } from "./task-plan";
import { commonTimes, intersect, timeBandsFor, toWindow, type Bands, type TimePreference } from "./time-preferences";
import {
  placeOf, placeTimeline, type BlockPlace, type PlacePreference, type PlaceTag,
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
  days: { date: string; actionCount: number; minutes: number }[];
  unplacedMinutes: number;
  horizonComplete: boolean;
}

/** `where` は場所が分かる空きに置いたときだけ付く。 */
export type PlacedBlock = Block & { where?: BlockPlace };
export type PlacedEvent = BusyInterval & { place?: PlaceTag };
export interface PlaceStay extends PlaceTag { start: string; end: string }

export interface DayPlan {
  decision: DayDecision;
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
  slotContext: CallSlotContext;
  deadlineRisks: DeadlineRisk[];
  currentWindow?: FreeWindow;
  taskQuestions: TaskQuestion[];
  tomorrowStart?: string;
  tomorrowMinutes?: number;
  selectedRemainingMinutes?: number;
}

export interface DayPlanInput {
  now: string;
  timeZone: string;
  profile: ProfileRow;
  events: PlacedEvent[];
  /** 端末が伝えた、空き時間に本人がいる場所。座標は受け取らない。 */
  places?: PlaceStay[];
  sleep: SleepNight[];
  rest?: Rest;
  dayStart?: string;
  tiredAt?: string;
  lighterUntil?: string;
  declined?: { actionId: string; until: string }[];
  ratios?: ReadonlyMap<string, number>;
  doneMinutesToday?: number;
  doneHeavyMinutesToday?: number;
  offerRest?: boolean;
  meals?: MealClockMinutes;
  prepMinutes?: number;
  tasks: PlanningTask[];
  level?: ConditionLevel | null;
  score?: number | null;
  axes?: ConditionAxes | null;
  habit?: PlacementHabit;
  timePreferences?: readonly TimePreference[];
  placePreferences?: readonly PlacePreference[];
  /** 端末が「今日は抑える」と伝えたときだけ true。理由は受け取らず、保存もしない。 */
  easeToday?: boolean;
  /** 明日から `through` までの予定。あるときだけ、締切までの配分を先の日の空きに広げる。 */
  future?: { through: string; busy: BusyInterval[] };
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
  if (!input.offerRest && day.rest !== "short" && day.rest !== "very_short" && day.debt < NAP_DEBT_MINUTES) return;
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

export type BuiltDayPlan = DayPlan & CallPlanContext & { assignments?: FutureAssignment[] };

export function buildDayPlan(input: DayPlanInput): Promise<BuiltDayPlan> {
  const { timeZone } = input;
  const now = Date.parse(input.now);
  const date = planDateFor(input.now, timeZone);
  const spans = placeTimeline(input.events, input.places);
  const today = planningWindow(input, date, input.events, spans);
  const future = futureAvailabilityFor(input, date);
  const open = input.tasks.filter(task => task.status === "open" && !task.completed_at);
  const ordered = [...open].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  const { decision, tomorrow, spread, assignments, tasks, timeBands, place } = projectDays(input, ordered, today, future, spans);
  const { next } = decision;
  const selected = "block" in next ? next.block : undefined;
  const selectedRemainingMinutes = tasks.find(t => t.id === selected?.taskId)?.actions.reduce((sum, a) => sum + a.minutes, 0);
  const nextAction = selected
    ? { taskId: selected.taskId, nodeId: selected.actionId, title: selected.title, start: selected.start } : null;
  const blocks = blocksFor(decision, today);
  const loads = new Map(decision.blocks.map(b => [b.actionId, loadFor[b.need]]));
  for (const block of blocks) {
    const load = block.stepId && loads.get(block.stepId);
    const where = load && placeOf(block, load, spans, place, input.habit?.places);
    if (where) block.where = where;
  }
  const windows = availability(today, timeBands, place);
  const free = blocks.reduce<FreeWindow[]>(withoutInterval, windows);
  const minutes = selected ? (selected.end - selected.start) / MINUTE : STEP_MINUTES;
  const bedtimeAt = localIso(today.bedtime, timeZone);
  const slots = callSlotDay({
    date, timeZone, now: next.kind === "rest" ? next.until : now, bedtimeAt, free, blocks, minutes, events: input.events,
    remainingMinutes: decision.limitMinutes - decision.usedMinutes, breakMinutes: BREAK_MINUTES,
  });
  const slotContext: CallSlotContext = { timeZone, days: [slots] };
  const later = future[0];
  let tomorrowStart: string | undefined;
  let tomorrowMinutes: number | undefined;
  if (later && tomorrow && input.future) {
    const time = timeBandsFor(later.date, timeZone, input.timePreferences);
    const fixed = { ...tomorrow, blocks: tomorrow.blocks.filter(b => b.agreed) };
    const reserved = blocksFor(fixed, later);
    const booked = fixed.blocks.reduce((sum, b) => sum + (b.end - b.start) / MINUTE, 0);
    const candidate = tomorrow.blocks.find(b => !b.agreed && (!selected || b.actionId === selected.actionId));
    tomorrowMinutes = !selected && candidate ? (candidate.end - candidate.start) / MINUTE : minutes;
    const available = callSlotDay({
      date: later.date, timeZone, now, bedtimeAt: localIso(later.bedtime, timeZone), events: input.future.busy,
      free: reserved.reduce<FreeWindow[]>(withoutInterval, availability(later, time)), blocks: reserved,
      remainingMinutes: tomorrow.limitMinutes - booked, minutes: tomorrowMinutes, breakMinutes: BREAK_MINUTES,
    });
    slotContext.days.push(available);
    const action = selected ?? candidate;
    const task = tasks.find(t => t.id === action?.taskId);
    const cutoff = Math.min(task?.dueAt ?? Infinity, task?.workUntil ?? Infinity);
    const length = available.blockMinutes * MINUTE;
    const choices = available.free.map(toWindow).map(w => ({ start: w.start, end: Math.min(w.end, cutoff) }))
      .filter(w => w.end - w.start >= length);
    const preferred = intersect(choices, commonTimes(time, "suits")).find(w => w.end - w.start >= length);
    const start = candidate && choices.some(w => w.start <= candidate.start && candidate.start + length <= w.end)
      ? candidate.start : preferred?.start ?? choices[0]?.start;
    if (start !== undefined && available.remainingFocusBlocks > 0) tomorrowStart = localIso(start, timeZone);
  }
  const counts = new Map(tasks.map(t => [t.id, t.actions.length]));
  const taskQuestions = taskQuestionsFor({ now: input.now, tasks: open.map(task => ({
    id: task.id, title: task.title, dueAt: task.due_at ?? undefined, remainingActions: counts.get(task.id) ?? 0,
    planningGaps: {
      confirmCount: !task.decompose_failed, breakdown: task.decompose_failed,
      missingQuantityFor: isTaskKind(task.kind) && hasCountUnit(task.kind) && task.quantity == null ? task.kind : undefined,
    },
  })) });
  const proposedRest = proposeRest(input, today, free);
  const hasConditionToday = input.level != null && Number.isFinite(input.score);
  const reasonKey = reasonFor(decision, tasks, blocks, today.free.filter(w => w.end > now), timeBands, place);
  return Promise.resolve({
    date, decision, blocks, nextAction, actionCount: new Set(decision.blocks.map(b => b.actionId)).size,
    level: hasConditionToday && input.level ? input.level : "steady", hasConditionToday,
    ...(hasConditionToday && input.axes ? { axes: input.axes } : {}),
    ...(reasonKey ? { reasonKey } : {}),
    events: input.events, windDownAt: localIso(today.windDown, timeZone), bedtimeAt, sleepDebtMinutes: today.debt,
    ...(proposedRest ? { proposedRest } : {}),
    pacing: {
      eased: !input.rest && input.easeToday === true, maxFocusBlocks: decision.blocks.length + slots.remainingFocusBlocks,
      breakMinutes: BREAK_MINUTES, longBreakEvery: 2, longBreakMinutes: BREAK_MINUTES,
    },
    ...(input.future ? { spread, assignments } : {}),
    currentWindow: windows.find(w => w.start <= now && now < w.end),
    deadlineRisks: deadlineRisks(open, decision, spread, date, now, timeZone),
    slotContext, tomorrowStart, tomorrowMinutes, selectedRemainingMinutes, taskQuestions,
  });
}
