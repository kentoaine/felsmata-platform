import {
  addDays, atLocal, buildPlan, capacityFor, DEFAULT_PLACEMENT_HABIT, DEFAULT_PROFILE, localDate, localIso, NAP_DEBT_MINUTES, napInterval, placeBlocks, planDateFor,
  type Block, type CalendarEvent, type ConditionAxes, type FreeWindow, type MealClockMinutes,
  type DeadlineAllocation, type PendingStep, type PlacementCapacity, type PlacementHabit, type PlacementReasonKey, type RhythmInput, type RhythmPlan, type TaskQuestion,
} from "@felsmata/rhythm";
import { callSlotDay, type CallSlotContext } from "./call-slots";
import { futureAvailabilityFor } from "./future-days";
import { isTaskKind } from "./task-plan";
import {
  STEP_MINUTES, type BusyInterval, type ConditionLevel, type ProfileRow, type SleepNight, type StepRow, type TaskWithSteps,
} from "./models";

const MINUTE = 60_000;
const UNDATED_BUDGET_MINUTES = 2 * STEP_MINUTES;

/** 抑える日の集中と休憩。画面はこれを見て案内する。 */
export interface Pacing {
  eased: boolean;
  maxFocusBlocks: number;
  breakMinutes: number;
  longBreakMinutes: number;
  longBreakEvery: number;
}

/** 締切までの配分の1タスク分。日ごとの分数は未完了の歩の合計にそろえてある。 */
export interface SpreadItem {
  taskId: string;
  dueAt: string;
  remainingMinutes: number;
  days: { date: string; minutes: number }[];
  unplacedMinutes: number;
  horizonComplete: boolean;
}

export interface DayPlan {
  date: string;
  level: ConditionLevel;
  hasConditionToday?: boolean;
  /** 今日の目安があるときだけ付く、軸ごとの段階。 */
  axes?: ConditionAxes;
  reasonKey?: PlacementReasonKey;
  blocks: Block[];
  events: BusyInterval[];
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
  currentWindow?: FreeWindow;
  taskQuestions: TaskQuestion[];
  tomorrowStart?: string;
}

export interface DayPlanInput {
  now: string;
  timeZone: string;
  profile: ProfileRow;
  events: BusyInterval[];
  sleep: SleepNight[];
  offerRest?: boolean;
  meals?: MealClockMinutes;
  prepMinutes?: number;
  tasks: TaskWithSteps[];
  level?: ConditionLevel | null;
  score?: number | null;
  axes?: ConditionAxes | null;
  habit?: PlacementHabit;
  /** 端末が「今日は抑える」と伝えたときだけ true。理由は受け取らず、保存もしない。 */
  easeToday?: boolean;
  /** 明日から `through` までの予定。あるときだけ、締切までの配分を先の日の空きに広げる。 */
  future?: { through: string; busy: BusyInterval[] };
}

/** 歩の重さは、属する工程の重さを使う。工程が無い歩はタスクの重さ。 */
export function stepLoad(task: TaskWithSteps, step: Pick<StepRow, "phase_id">): TaskWithSteps["load"] {
  return task.fm_task_phases.find((phase) => phase.id === step.phase_id)?.load ?? task.load;
}

function undoneSteps(task: TaskWithSteps): StepRow[] {
  return task.fm_task_steps.filter((step) => step.done_at === null).sort((a, b) => a.position - b.position);
}

/** 未完了の歩を先頭から足して `minutes` 以上になる最小の合計。届かなければ全部の合計。 */
function stepsCovering(steps: readonly { minutes: number }[], minutes: number): number {
  if (minutes <= 0) return 0;
  let total = 0;
  for (const step of steps) {
    total += step.minutes;
    if (total >= minutes) break;
  }
  return total;
}

/** 未完了の歩。無いときは仮の1歩(25分)で数える。 */
function stepsOrProvisional(task: TaskWithSteps): { minutes: number }[] {
  const undone = undoneSteps(task);
  return undone.length > 0 ? undone : [{ minutes: STEP_MINUTES }];
}

function todayBudget(task: TaskWithSteps, allocation: DeadlineAllocation | undefined, now: number): number {
  if (!allocation || task.due_at === null || Date.parse(task.due_at) <= now) return UNDATED_BUDGET_MINUTES;
  return stepsCovering(stepsOrProvisional(task), allocation.todayMinutes);
}

/**
 * 日ごとの分数を、未完了の歩の累計に切り上げてそろえる。
 * 今日の分は、配分ではなく実際に置いた集中の分数にする。入りきらなかった分は `unplacedMinutes` に出す。
 */
function spreadFor(
  tasks: TaskWithSteps[], allocations: readonly DeadlineAllocation[], date: string, placedToday: ReadonlyMap<string, number>,
): SpreadItem[] {
  return allocations.flatMap((allocation) => {
    const task = tasks.find((item) => item.id === allocation.taskId);
    if (!task) return [];
    const steps = stepsOrProvisional(task);
    const placed = placedToday.get(allocation.taskId) ?? 0;
    let cumulative = 0;
    let previous = placed;
    const later = allocation.days.flatMap((day) => {
      cumulative += day.minutes;
      const covered = stepsCovering(steps, cumulative);
      const minutes = covered - previous;
      previous = Math.max(previous, covered);
      return day.date !== date && minutes > 0 ? [{ date: day.date, minutes }] : [];
    });
    const days = [...(placed > 0 ? [{ date, minutes: placed }] : []), ...later];
    const planned = placed + later.reduce((sum, day) => sum + day.minutes, 0);
    return [{
      taskId: allocation.taskId, dueAt: allocation.dueAt, remainingMinutes: allocation.remainingMinutes, days,
      unplacedMinutes: Math.max(0, allocation.remainingMinutes - planned), horizonComplete: allocation.horizonComplete,
    }];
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

function pendingSteps(tasks: TaskWithSteps[], plan: RhythmPlan, now: number): PendingStep[] {
  const allocations = new Map((plan.plannedAllocations ?? []).map((item) => [item.taskId, item]));
  return tasks.flatMap((task) => {
    const undone = undoneSteps(task);
    const steps = undone.length > 0
      ? undone.map((step) => ({ stepId: step.id, stepTitle: step.title, minutes: step.minutes, load: stepLoad(task, step) }))
      : [{ stepId: task.id, stepTitle: "", minutes: STEP_MINUTES, load: task.load }];
    return steps.map((step) => ({
      ...step,
      taskId: task.id,
      taskTitle: task.title,
      dueAt: task.due_at === null ? null : Date.parse(task.due_at),
      todayBudgetMinutes: todayBudget(task, allocations.get(task.id), now),
    }));
  });
}

function focusMinutesByTask(blocks: readonly Block[]): Map<string, number> {
  const minutes = new Map<string, number>();
  for (const block of blocks) {
    if (block.kind === "focus" && block.taskId) minutes.set(block.taskId, (minutes.get(block.taskId) ?? 0) + (block.end - block.start) / MINUTE);
  }
  return minutes;
}

function remainingMinutes(task: TaskWithSteps): number {
  const undone = task.fm_task_steps.filter((step) => step.done_at === null);
  return undone.length > 0 ? undone.reduce((sum, step) => sum + step.minutes, 0) : STEP_MINUTES;
}

function withoutInterval(windows: FreeWindow[], start: number, end: number): FreeWindow[] {
  return windows.flatMap((window) => {
    if (end <= window.start || window.end <= start) return [window];
    return [
      ...(window.start < start ? [{ start: window.start, end: start }] : []),
      ...(end < window.end ? [{ start: end, end: window.end }] : []),
    ];
  });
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

/**
 * 通話で「今日この時刻から始める」と決めたタスクの次の一歩を、その時刻以降の最初の空きに先に置く。
 */
function placeAgreed(input: { steps: PendingStep[]; agreed: Map<string, number>; windows: FreeWindow[]; now: number; capacity: PlacementCapacity }) {
  let windows = [...input.windows].sort((a, b) => a.start - b.start);
  const blocks: Block[] = [];
  const placed = new Map<string, { step: PendingStep; restEnd: number }>();
  let minutes = 0;
  const order = [...input.agreed].sort((a, b) => a[1] - b[1]);
  for (const [taskId, at] of order) {
    const step = input.steps.find((candidate) => candidate.taskId === taskId);
    if (!step || placed.size >= input.capacity.maxFocusBlocks || minutes + step.minutes > input.capacity.maxFocusMinutes) continue;
    const length = step.minutes * MINUTE;
    const window = windows.find((candidate) => Math.max(candidate.start, at, input.now) + length <= candidate.end);
    if (!window) continue;
    const start = Math.max(window.start, at, input.now);
    const restEnd = Math.min(window.end, start + length + input.capacity.breakMinutes * MINUTE);
    blocks.push({ kind: "focus", start, end: start + length, taskId: step.taskId, stepId: step.stepId, title: step.stepTitle || step.taskTitle });
    if (restEnd > start + length) blocks.push({ kind: "break", start: start + length, end: restEnd, title: "休憩" });
    windows = withoutInterval(windows, start, restEnd);
    placed.set(taskId, { step, restEnd });
    minutes += step.minutes;
  }
  return {
    blocks,
    windows,
    steps: input.steps.flatMap((step) => {
      if (!input.agreed.has(step.taskId)) return [step];
      const first = placed.get(step.taskId);
      if (!first || first.step === step) return [];
      return [{ ...step, earliestWindowStart: first.restEnd, todayBudgetMinutes: Math.max(0, step.todayBudgetMinutes - first.step.minutes) }];
    }),
    count: placed.size,
    minutes,
  };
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
  const open = input.tasks.filter((task) => task.status === "open");
  const hasConditionToday = input.level != null && Number.isFinite(input.score);
  const axes = hasConditionToday && input.axes ? input.axes : undefined;
  const eased = input.easeToday === true;
  const capacity = capacityFor(input.level, input.score, axes, { eased });
  const habit = input.habit ?? DEFAULT_PLACEMENT_HABIT;
  const limit = Math.min(capacity.maxFocusBlocks, habit.maxFocusBlocks ?? capacity.maxFocusBlocks);
  const usePreference = capacity.level === "steady" && capacity.heavyPlacement === "unchanged"
    && habit.heavyPlacement !== "unchanged" && !(axes?.recovery === "low" && habit.heavyPlacement === "earlier");
  const profile = {
    ...DEFAULT_PROFILE,
    defaultWakeMinute: input.profile.wake_minutes,
    preferredBedtimeMinute: input.profile.bedtime_minutes % 1440,
    prepMinutes: input.prepMinutes ?? DEFAULT_PROFILE.prepMinutes,
  };
  const reserveMorningPrep = input.prepMinutes !== undefined;
  // 先の日の空きを渡すと配分が今日の分を均等割りにするので、今日の上限(集中の最大分)を配分にも効かせる。
  const future = input.future && {
    futureAvailability: futureAvailabilityFor({
      date, timeZone: input.timeZone, profile, reserveMorningPrep, mealClockMinutes: input.meals, ...input.future,
    }),
    todayWorkLimitMinutes: limit * capacity.blockMinutes,
  };
  const rhythmInput: RhythmInput = {
    date,
    timeZone: input.timeZone,
    now: input.now,
    profile,
    reserveMorningPrep,
    events,
    noTaskIntervals: input.events.filter((event) => event.noTaskOnly),
    sleep: input.sleep.map((night) => ({ ...night, source: "wearable" as const })),
    offerRest: input.offerRest,
    tasks: open.map((task) => ({
      id: task.id,
      title: task.title,
      remainingMinutes: remainingMinutes(task),
      planningGaps: task.completed_at || (task.fm_task_steps.length > 0 && task.fm_task_steps.every(step => step.done_at)) ? undefined : {
        estimate: task.estimate_minutes == null,
        missingQuantityFor: isTaskKind(task.kind) && task.quantity == null && task.estimate_source !== "stated" ? task.kind : undefined,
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
  const slots = plan.slots.map((slot) => ({ start: Date.parse(slot.start), end: Date.parse(slot.end) }));
  // 配分の境目で刻まれた窓は、短い断片を捨てる前につなぐ。
  const windows = (future ? joinTouching(slots) : slots).filter((window) => window.end - Math.max(window.start, now) >= 5 * MINUTE);
  const agreedFor = (day: string) => new Map(open.flatMap((task) => {
    if (!task.planned_at) return [];
    const at = Date.parse(task.planned_at);
    return Number.isFinite(at) && planDateFor(task.planned_at, input.timeZone) === day ? [[task.id, at] as const] : [];
  }));
  const steps = pendingSteps(open, plan, now);
  const first = placeAgreed({ steps, agreed: agreedFor(date), windows, now, capacity });
  // 当日の上限内で入った約束は残し、傾向で減らすのはこれから提案する分だけ。
  const maxFocusBlocks = Math.max(first.count, limit);
  let tomorrowStart: string | undefined;
  let tomorrowSlots;
  if (future?.futureAvailability.fullTomorrow && input.future) {
    const tomorrow = addDays(date, 1);
    const capacity = capacityFor(null, null);
    const agreed = agreedFor(tomorrow);
    const available = (intervals: { start: string; end: string }[]) => placeAgreed({
      steps, agreed, now, capacity,
      windows: joinTouching(intervals.map(slot => ({ start: Date.parse(slot.start), end: Date.parse(slot.end) }))),
    });
    const remaining = available(future.futureAvailability.intervals.filter(slot => localDate(Date.parse(slot.start), input.timeZone) === tomorrow));
    const next = remaining.windows.find(w => w.start > now && w.end - w.start >= STEP_MINUTES * MINUTE);
    if (next) tomorrowStart = localIso(next.start, input.timeZone);
    const { intervals, bedtimeAt } = future.futureAvailability.fullTomorrow;
    const full = available(intervals);
    tomorrowSlots = callSlotDay({
      date: tomorrow, timeZone: input.timeZone, now, bedtimeAt, free: full.windows, blocks: full.blocks, events: input.future.busy, capacity,
    });
  }
  const rest = placeBlocks({
    now,
    noon: atLocal(date, usePreference ? habit.boundaryMinute : DEFAULT_PLACEMENT_HABIT.boundaryMinute, input.timeZone),
    capacity: {
      ...capacity,
      heavyPlacement: usePreference ? habit.heavyPlacement : capacity.heavyPlacement,
      maxFocusBlocks: maxFocusBlocks - first.count,
      maxFocusMinutes: maxFocusBlocks * capacity.blockMinutes - first.minutes,
    },
    score: input.score,
    windows: first.windows,
    steps: first.steps,
  });
  const placement = { ...rest, blocks: [...first.blocks, ...rest.blocks].sort((a, b) => a.start - b.start) };
  const free = rest.blocks.reduce((remaining, block) => withoutInterval(remaining, block.start, block.end), first.windows);
  const todaySlots = callSlotDay({
    date, timeZone: input.timeZone, now, bedtimeAt: plan.latestBedtime, free, blocks: placement.blocks,
    events: input.events, capacity: { ...capacity, maxFocusBlocks },
  });
  const proposedRest = input.offerRest || axes?.sleep === "low" || plan.sleepDebtMinutes >= NAP_DEBT_MINUTES
    ? proposeRest(rhythmInput, plan, free) : undefined;
  return {
    date,
    level: capacity.level,
    hasConditionToday,
    ...(axes ? { axes } : {}),
    currentWindow: windows.find((window) => window.start <= now && now < window.end),
    slotContext: { timeZone: input.timeZone, days: tomorrowSlots ? [todaySlots, tomorrowSlots] : [todaySlots] },
    tomorrowStart,
    taskQuestions: plan.questions?.filter(question => question.topic === "task") ?? [],
    ...placement,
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
    ...(future ? { spread: spreadFor(open, plan.plannedAllocations ?? [], date, focusMinutesByTask(placement.blocks)) } : {}),
  };
}
