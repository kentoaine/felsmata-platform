import {
  addDays, atLocal, buildPlan, capacityFor, DEFAULT_PLACEMENT_HABIT, DEFAULT_PROFILE, futureWorkday, localIso,
  FOCUS_MS, NAP_DEBT_MINUTES, napInterval, isNearDeadline, nextAction, placeBlocks, planDateFor, withoutInterval,
  type Block, type CalendarEvent, type ConditionAxes, type FocusWindows, type FreeWindow, type MealClockMinutes,
  type PendingStep, type PlacementHabit, type PlacementReasonKey, type RhythmInput, type RhythmPlan, type TaskQuestion,
} from "@felsmata/rhythm";
import { agreedBlocks, type AgreedAction } from "./agreed-blocks";
import { knownActionCount, minutesForActions, stepLoad, taskActions } from "./task-actions";
import { deadlineRisks, deadlineSpread, type DeadlineRisk } from "./deadline-risk";
import { callSlotDay, type CallSlotContext } from "./call-slots";
import { futureAvailabilityFor } from "./future-days";
import { hasCountUnit } from "./task-kind-text";
import { isTaskKind } from "./task-plan";
import { commonTimes, intersect, localInterval, timeBandsFor, toWindow, type TimePreference } from "./time-preferences";
import {
  placeAwareReason, placeBandsFor, placeOf, placeTimeline, withPlaceBands,
  type BlockPlace, type PlacePreference, type PlaceTag,
} from "./place-preferences";
import {
  type BusyInterval, type ConditionLevel, type ProfileRow, type SleepNight, type PlanningTask,
} from "./models";

const MINUTE = 60_000;
const DEFAULT_TODAY_ACTIONS = 2;

/** 抑える日の集中と休憩。画面はこれを見て案内する。 */
export interface Pacing {
  eased: boolean;
  maxFocusBlocks: number;
  breakMinutes: number;
  longBreakMinutes: number;
  longBreakEvery: number;
}

/** 0.2.0 が読む分数は、行動の個数から応答を作るときだけ換算する。 */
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
}

export interface DayPlanInput {
  now: string;
  timeZone: string;
  profile: ProfileRow;
  events: PlacedEvent[];
  /** 端末が伝えた、空き時間に本人がいる場所。座標は受け取らない。 */
  places?: PlaceStay[];
  sleep: SleepNight[];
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

/** 今日の実配置を確保したうえで先の日へ配り直す。約束や回避帯で今日の個数が変わっても重複させない。 */
function spreadFor(input: RhythmInput, plan: RhythmPlan, blocks: readonly Block[]): SpreadItem[] {
  const { allocations } = deadlineSpread(input, plan, blocks);
  return allocations.map(({ taskId, dueAt, remainingActions, days, horizonComplete }) => {
    const todayActions = blocks.filter(block => block.kind === "focus" && block.taskId === taskId).length;
    const later = days.filter(day => day.date > input.date);
    const unplacedActions = remainingActions - todayActions - later.reduce((n, day) => n + day.actionCount, 0);
    const assigned = [...(todayActions ? [{ date: input.date, actionCount: todayActions }] : []), ...later];
    return {
      taskId, dueAt, remainingActions, todayActions, unplacedActions, horizonComplete,
      days: assigned.map(day => ({ ...day, minutes: minutesForActions(day.actionCount) })),
      remainingMinutes: minutesForActions(remainingActions), unplacedMinutes: minutesForActions(unplacedActions),
    };
  });
}

/** 端が接している空きは1つの窓にまとめる。配分の境目で刻まれた窓に 25 分が入らなくなるのを防ぐ。 */
function joinTouching(windows: FreeWindow[]): FreeWindow[] {
  return [...windows].sort((a, b) => a.start - b.start).reduce<FreeWindow[]>((joined, window) => {
    const last = joined.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else joined.push({ ...window });
    return joined;
  }, []);
}

interface OpenTask {
  task: PlanningTask;
  actions: ReturnType<typeof taskActions>;
}

function pendingSteps(tasks: OpenTask[], plan: RhythmPlan, now: number, hasAvoid: boolean): PendingStep[] {
  const allocations = new Map((plan.plannedAllocations ?? []).map(item => [item.taskId, item.todayActions]));
  return tasks.flatMap(({ task, actions }) => {
    const dueAt = task.due_at === null ? null : Date.parse(task.due_at);
    const count = dueAt !== null && dueAt > now ? allocations.get(task.id) : undefined;
    const todayActions = count ?? DEFAULT_TODAY_ACTIONS;
    return actions.map(step => ({
      stepId: step.id, stepTitle: step.title, load: stepLoad(task, step), taskId: task.id, taskTitle: task.title, dueAt,
      todayActions: hasAvoid && isNearDeadline(dueAt, now) && !todayActions ? 1 : todayActions,
    }));
  });
}

function highlightedAction(open: OpenTask[], blocks: Block[], now: number): DayPlan["nextAction"] {
  const tasks = new Map(open.map(({ task }) => [task.id, task]));
  const selected = nextAction(blocks.flatMap(block => {
    const task = block.taskId && tasks.get(block.taskId);
    if (!task || block.kind !== "focus" || !block.stepId) return [];
    return [{
      taskId: task.id, nodeId: block.stepId, title: block.title, start: block.start,
      dueAt: task.due_at ? Date.parse(task.due_at) : null, plannedAt: task.planned_at ? Date.parse(task.planned_at) : null,
    }];
  }), now);
  if (!selected) return null;
  const { taskId, nodeId, title, start } = selected;
  return { taskId, nodeId, title, start };
}

function focusWindowsFor(windows: FreeWindow[], steps: PendingStep[], bands: ReturnType<typeof timeBandsFor>, now: number) {
  const times: FocusWindows = {};
  for (const load of new Set(steps.map(step => step.load))) {
    const { avoid, suits } = bands[load];
    const blocked = avoid.filter(b => windows.some(w => Math.max(w.start, b.start, now) < Math.min(w.end, b.end)));
    const allowed = blocked.reduce(withoutInterval, windows);
    const preferred = intersect(allowed, suits).filter(w => w.end > now);
    if (blocked.length || preferred.length) times[load] = { allowed, preferred };
  }
  return Object.keys(times).length ? times : undefined;
}

function proposeRest(input: RhythmInput, plan: RhythmPlan, free: FreeWindow[]): DayPlan["proposedRest"] {
  const nap = plan.slots.flatMap((slot) => slot.candidates).find((candidate) => candidate.choice === "nap");
  if (nap && free.some((window) => window.start <= Date.parse(nap.start) && Date.parse(nap.end) <= window.end)) {
    return { start: nap.start, end: nap.end };
  }
  for (const window of free) {
    const interval = napInterval(input, [window.start, window.end]);
    if (interval) return { start: localIso(interval[0], input.timeZone), end: localIso(interval[1], input.timeZone) };
  }
}

/** 締切からの逆算と睡眠の時刻は rhythm に任せ、その空き時間に 25 分の集中を並べる。 */
export async function buildDayPlan(input: DayPlanInput): Promise<DayPlan & CallPlanContext> {
  const date = planDateFor(input.now, input.timeZone);
  const events: CalendarEvent[] = input.events.filter((event) => !event.noTaskOnly).map((event, index) => ({
    id: `event-${String(index)}`,
    title: event.title,
    start: event.start,
    end: event.end,
    category: "unknown",
    fixed: true,
  }));
  const unfinished = input.tasks.filter(task => task.status === "open" && !task.completed_at);
  const open = unfinished.map(task => ({ task, actions: taskActions(task) })).filter(item => item.actions.length);
  const agreements = open.flatMap(({ task, actions }): AgreedAction[] => {
    const first = actions[0];
    if (!first || !task.planned_at || !Number.isFinite(Date.parse(task.planned_at))) return [];
    return [{ taskId: task.id, stepId: first.id, title: first.title, at: Date.parse(task.planned_at),
      date: planDateFor(task.planned_at, input.timeZone) }];
  });
  const hasConditionToday = input.level != null && Number.isFinite(input.score);
  const axes = hasConditionToday && input.axes ? input.axes : undefined;
  const eased = input.easeToday === true;
  const capacity = capacityFor(input.level, input.score, axes, { eased });
  const habit = input.habit ?? DEFAULT_PLACEMENT_HABIT;
  const limit = Math.min(capacity.maxFocusBlocks, habit.maxFocusBlocks ?? capacity.maxFocusBlocks);
  const useUsualHabit = capacity.level === "steady" && capacity.heavyPlacement === "unchanged"
    && !(axes?.recovery === "low" && habit.heavyPlacement === "earlier");
  const profile = {
    ...DEFAULT_PROFILE,
    defaultWakeMinute: input.profile.wake_minutes,
    preferredBedtimeMinute: input.profile.bedtime_minutes % 1440,
    prepMinutes: input.prepMinutes ?? DEFAULT_PROFILE.prepMinutes,
  };
  const reserveMorningPrep = input.prepMinutes !== undefined;
  const timeBands = timeBandsFor(date, input.timeZone, input.timePreferences);
  const spans = placeTimeline(input.events, input.places);
  const memoryPlaceBands = placeBandsFor(spans, input.placePreferences);
  const placeBands = placeBandsFor(spans, input.placePreferences, input.habit?.places);
  const bands = withPlaceBands(timeBands, placeBands);
  const hasPreferences = !!input.timePreferences?.length || !!input.placePreferences?.length || !!input.habit?.places.length;
  const avoidAll = commonTimes(bands, "avoid");
  const noTask = input.events.filter(event => event.noTaskOnly);
  const standard = capacityFor(null, null);
  const futureCapacity = { ...standard, maxFocusBlocks: Math.min(standard.maxFocusBlocks, habit.maxFocusBlocks ?? standard.maxFocusBlocks) };
  const future = input.future && {
    futureAvailability: futureAvailabilityFor({
      date, timeZone: input.timeZone, profile, reserveMorningPrep, mealClockMinutes: input.meals, ...input.future,
      timePreferences: input.timePreferences, agreements, capacity: futureCapacity,
      taskLoads: input.timePreferences?.length ? open.map(({ task, actions }) => {
        const loads = [...new Set(actions.map(step => stepLoad(task, step)))];
        return { taskId: task.id, loads: loads.length ? loads : [task.load] };
      }) : undefined,
    }),
    todayCapacity: { ...capacity, maxFocusBlocks: limit }, futureCapacity,
  };
  const rhythmInput: RhythmInput = {
    date,
    timeZone: input.timeZone,
    now: input.now,
    profile,
    reserveMorningPrep,
    events,
    noTaskIntervals: [...noTask, ...avoidAll.map(w => localInterval(w, input.timeZone))],
    sleep: input.sleep.map((night) => ({ ...night, source: "wearable" as const })),
    offerRest: input.offerRest,
    tasks: open.map(({ task, actions }) => ({
      id: task.id,
      title: task.title,
      remainingActions: actions.length,
      firstStep: actions[0]?.title,
      provisional: actions[0]?.provisional,
      planningGaps: {
        confirmCount: !task.decompose_failed,
        missingQuantityFor: isTaskKind(task.kind) && hasCountUnit(task.kind) && task.quantity == null ? task.kind : undefined,
        breakdown: task.decompose_failed,
      },
      ...(task.due_at === null ? {} : { dueAt: task.due_at }),
    })),
    meals: {},
    mealClockMinutes: input.meals,
    ...future,
  };
  const plan = await buildPlan(rhythmInput);
  const now = Date.parse(input.now);
  const slots = plan.slots.map(toWindow);
  // 配分の境目で刻まれた窓は、短い断片を捨てる前につなぐ。
  const windows = (future ? joinTouching(slots) : slots).filter((window) => window.end - Math.max(window.start, now) >= 5 * MINUTE);
  const hasAvoid = avoidAll.some(b => b.end > now && b.start < Date.parse(plan.windDown));
  const windowsBeforePreferences = hasAvoid ? futureWorkday({ ...rhythmInput, noTaskIntervals: noTask }).intervals.map(toWindow) : windows;
  const later = new Set(agreements.filter(a => a.date > date).map(a => a.taskId));
  const pending = open.filter(({ task }) => !later.has(task.id));
  const steps = pendingSteps(pending, plan, now, hasAvoid);
  let tomorrowStart: string | undefined;
  let tomorrowSlots;
  if (future?.futureAvailability.tomorrow && input.future) {
    const tomorrow = addDays(date, 1);
    const { windows, blocks, avoidAll, suits, startWindows, bedtimeAt } = future.futureAvailability.tomorrow;
    const free = avoidAll.reduce(withoutInterval, windows);
    tomorrowSlots = callSlotDay({
      date: tomorrow, timeZone: input.timeZone, now, bedtimeAt, free, blocks, events: input.future.busy, capacity: futureCapacity,
    });
    const candidates = intersect(tomorrowSlots.free.map(toWindow), startWindows);
    const fits = (w: FreeWindow) => w.start > now && w.end - w.start >= FOCUS_MS;
    const next = intersect(candidates, suits).find(fits) ?? candidates.find(fits);
    if (next && tomorrowSlots.remainingFocusBlocks > 0) tomorrowStart = localIso(next.start, input.timeZone);
  }
  let agreed = agreements.filter(a => a.date === date);
  const held = new Map(agreed.map(a => [a.taskId, a.stepId]));
  const place = (reservations: AgreedAction[]) => {
    const first = agreedBlocks(reservations, windowsBeforePreferences, now, capacity);
    const remaining = steps.flatMap(step => {
      if (!held.has(step.taskId)) return [step];
      const earliestWindowStart = first.ends.get(step.taskId);
      if (!earliestWindowStart || held.get(step.taskId) === step.stepId) return [];
      return [{ ...step, earliestWindowStart, todayActions: Math.max(0, step.todayActions - 1) }];
    });
    const focusWindows = focusWindowsFor(first.windows, remaining, bands, now);
    const useHabit = habit.heavyPlacement !== "unchanged" && (focusWindows !== undefined || useUsualHabit);
    const maxFocusBlocks = Math.max(first.ends.size, limit);
    const rest = placeBlocks({
      now, noon: atLocal(date, useHabit ? habit.boundaryMinute : DEFAULT_PLACEMENT_HABIT.boundaryMinute, input.timeZone),
      capacity: {
        ...capacity,
        heavyPlacement: useHabit ? habit.heavyPlacement : capacity.heavyPlacement,
        maxFocusBlocks,
      },
      score: input.score,
      windows: first.windows,
      reserved: first.blocks,
      steps: remaining,
      focusWindows,
    });
    return { maxFocusBlocks, ...rest };
  };
  let proposal = place(agreed);
  if (agreed.length && hasPreferences && focusWindowsFor(windowsBeforePreferences, steps, bands, now)) {
    const due = new Set(steps.filter(s => isNearDeadline(s.dueAt, now)).map(s => s.taskId));
    const count = (p: typeof proposal) => new Set(p.blocks.flatMap(b => b.taskId && due.has(b.taskId) ? [b.taskId] : [])).size;
    for (const block of proposal.blocks) {
      if (count(proposal) === due.size) break;
      if (!block.taskId || !agreed.some(a => a.taskId === block.taskId) || due.has(block.taskId)) continue;
      const alternative = agreed.filter(a => a.taskId !== block.taskId);
      const next = place(alternative);
      if (count(next) > count(proposal)) {
        agreed = alternative;
        proposal = next;
      }
    }
  }
  const { maxFocusBlocks, reasonKey, ...placement } = proposal;
  const loads = new Map(steps.map(step => [step.stepId, step.load]));
  const located = placement.blocks.map((block): PlacedBlock => {
    const load = block.kind === "focus" && block.stepId ? loads.get(block.stepId) : undefined;
    const where = load && placeOf(block, load, spans, placeBands, memoryPlaceBands);
    return where ? { ...block, where } : block;
  });
  const placeReason = placeAwareReason(reasonKey, located.flatMap(block => {
    const load = block.kind === "focus" && block.stepId ? loads.get(block.stepId) : undefined;
    return load ? [{ start: block.start, end: block.end, load }] : [];
  }), timeBands, placeBands);
  const free = placement.blocks.reduce(withoutInterval, windows);
  const todaySlots = callSlotDay({
    date, timeZone: input.timeZone, now, bedtimeAt: plan.latestBedtime, free, blocks: placement.blocks,
    events: input.events, capacity: { ...capacity, maxFocusBlocks },
  });
  const proposedRest = input.offerRest || axes?.sleep === "low" || plan.sleepDebtMinutes >= NAP_DEBT_MINUTES
    ? proposeRest(rhythmInput, plan, free) : undefined;
  const known = new Set(open.filter(({ task, actions }) => knownActionCount(task, actions)).map(({ task }) => task.id));
  const reserved = placement.blocks.filter(b => b.taskId && b.stepId && held.get(b.taskId) === b.stepId);
  const horizon = rhythmInput.futureAvailability ?? { knownThrough: plan.wakeTomorrow, intervals: [] };
  const beforeStart = agreements.filter(a => a.at > now && (!future || a.date === date))
    .map(a => ({ taskId: a.taskId, start: input.now, end: localIso(a.at, input.timeZone) }));
  const riskInput = {
    ...rhythmInput, tasks: rhythmInput.tasks.filter(t => known.has(t.id)), todayCapacity: { ...capacity, maxFocusBlocks },
    futureAvailability: { ...horizon, excluded: [...(horizon.excluded ?? []), ...beforeStart] },
  };
  return {
    date,
    level: capacity.level,
    hasConditionToday,
    ...(axes ? { axes } : {}),
    currentWindow: windows.find((window) => window.start <= now && now < window.end),
    deadlineRisks: deadlineRisks(riskInput, plan, windows, reserved, future?.futureAvailability.bedtimes ?? new Map(),
      unfinished.map(t => t.id)),
    slotContext: { timeZone: input.timeZone, days: tomorrowSlots ? [todaySlots, tomorrowSlots] : [todaySlots] },
    tomorrowStart,
    taskQuestions: plan.questions?.filter(question => question.topic === "task") ?? [],
    ...(placeReason ? { reasonKey: placeReason } : {}),
    blocks: located,
    actionCount: placement.blocks.filter(block => block.kind === "focus").length,
    nextAction: highlightedAction(open, placement.blocks, now),
    events: input.events,
    windDownAt: plan.windDown,
    bedtimeAt: plan.latestBedtime,
    sleepDebtMinutes: plan.sleepDebtMinutes,
    ...(proposedRest ? { proposedRest } : {}),
    pacing: {
      eased,
      maxFocusBlocks,
      breakMinutes: capacity.breakMinutes,
      longBreakMinutes: capacity.longBreakMinutes,
      longBreakEvery: capacity.longBreakEvery,
    },
    ...(future ? { spread: spreadFor(rhythmInput, plan, placement.blocks) } : {}),
  };
}
