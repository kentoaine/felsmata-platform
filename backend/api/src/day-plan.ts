import {
  atLocal, buildPlan, capacityFor, DEFAULT_PROFILE, localDate, placeBlocks, planDateFor,
  type Block, type CalendarEvent, type ConditionAxes, type FreeWindow, type MealClockMinutes,
  type PendingStep, type PlacementCapacity, type PlacementReasonKey, type RhythmPlan,
} from "@felsmata/rhythm";
import {
  STEP_MINUTES, type BusyInterval, type ConditionLevel, type ProfileRow, type SleepNight, type TaskWithSteps,
} from "./models";

const MINUTE = 60_000;
const UNDATED_BUDGET_MINUTES = 2 * STEP_MINUTES;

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
}

export interface DayPlanInput {
  now: string;
  timeZone: string;
  profile: ProfileRow;
  events: BusyInterval[];
  sleep: SleepNight[];
  meals?: MealClockMinutes;
  prepMinutes?: number;
  tasks: TaskWithSteps[];
  level?: ConditionLevel | null;
  score?: number | null;
  axes?: ConditionAxes | null;
}

function pendingSteps(tasks: TaskWithSteps[], plan: RhythmPlan): PendingStep[] {
  const budgets = new Map((plan.deadlineAllocations ?? []).map((item) => [item.taskId, item.todayMinutes]));
  return tasks.flatMap((task) => {
    const undone = task.fm_task_steps.filter((step) => step.done_at === null).sort((a, b) => a.position - b.position);
    const steps = undone.length > 0
      ? undone.map((step) => ({ stepId: step.id, stepTitle: step.title, minutes: step.minutes }))
      : [{ stepId: task.id, stepTitle: "", minutes: STEP_MINUTES }];
    return steps.map((step) => ({
      ...step,
      taskId: task.id,
      taskTitle: task.title,
      load: task.load,
      dueAt: task.due_at === null ? null : Date.parse(task.due_at),
      todayBudgetMinutes: budgets.get(task.id) ?? UNDATED_BUDGET_MINUTES,
    }));
  });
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

/**
 * 通話で「今日この時刻から始める」と決めたタスクの次の一歩を、その時刻以降の最初の空きに先に置く。
 * 置けた分は空き時間と今日の上限から引く。そのタスクの続きの一歩は、決めた時刻より前に出ないよう今日は置かない。
 * ほかのタスクは rhythm の置き方に任せる。
 */
function placeAgreed(input: { steps: PendingStep[]; agreed: Map<string, number>; windows: FreeWindow[]; now: number; capacity: PlacementCapacity }) {
  let windows = [...input.windows].sort((a, b) => a.start - b.start);
  const blocks: Block[] = [];
  const placed = new Set<PendingStep>();
  const placedTasks = new Set<string>();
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
    placed.add(step);
    placedTasks.add(step.taskId);
    minutes += step.minutes;
  }
  return {
    blocks,
    windows,
    steps: input.steps.filter((step) => !placedTasks.has(step.taskId)),
    capacity: {
      ...input.capacity,
      maxFocusBlocks: input.capacity.maxFocusBlocks - placed.size,
      maxFocusMinutes: input.capacity.maxFocusMinutes - minutes,
    },
  };
}

/** 締切からの逆算と睡眠の時刻は rhythm に任せ、その空き時間に 25 分の集中を並べる。 */
export async function buildDayPlan(input: DayPlanInput): Promise<DayPlan & { currentWindow?: FreeWindow }> {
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
  const plan = await buildPlan({
    date,
    timeZone: input.timeZone,
    now: input.now,
    profile: {
      ...DEFAULT_PROFILE,
      defaultWakeMinute: input.profile.wake_minutes,
      preferredBedtimeMinute: input.profile.bedtime_minutes % 1440,
      prepMinutes: input.prepMinutes ?? DEFAULT_PROFILE.prepMinutes,
    },
    reserveMorningPrep: input.prepMinutes !== undefined,
    events,
    noTaskIntervals: input.events.filter((event) => event.noTaskOnly),
    sleep: input.sleep.map((night) => ({ ...night, source: "wearable" as const })),
    tasks: open.map((task) => ({
      id: task.id,
      title: task.title,
      remainingMinutes: remainingMinutes(task),
      ...(task.due_at === null ? {} : { dueAt: task.due_at }),
    })),
    meals: {},
    mealClockMinutes: input.meals,
  });
  const now = Date.parse(input.now);
  const hasConditionToday = input.level != null && Number.isFinite(input.score);
  const axes = hasConditionToday && input.axes ? input.axes : undefined;
  const capacity = capacityFor(input.level, input.score, axes);
  const windows = plan.slots
    .map((slot) => ({ start: Date.parse(slot.start), end: Date.parse(slot.end) }))
    .filter((window) => window.end - Math.max(window.start, now) >= 5 * MINUTE);
  const agreed = new Map(open.flatMap((task) => {
    const at = task.planned_at ? Date.parse(task.planned_at) : Number.NaN;
    return Number.isFinite(at) && localDate(at, input.timeZone) === date ? [[task.id, at] as const] : [];
  }));
  const first = placeAgreed({ steps: pendingSteps(open, plan), agreed, windows, now, capacity });
  const rest = placeBlocks({
    now,
    noon: atLocal(date, 12 * 60, input.timeZone),
    capacity: first.capacity,
    score: input.score,
    windows: first.windows,
    steps: first.steps,
  });
  const placement = { ...rest, blocks: [...first.blocks, ...rest.blocks].sort((a, b) => a.start - b.start) };
  return {
    date,
    level: capacity.level,
    hasConditionToday,
    ...(axes ? { axes } : {}),
    currentWindow: windows.find((window) => window.start <= now && now < window.end),
    ...placement,
    events: input.events,
    windDownAt: plan.windDown,
    bedtimeAt: plan.latestBedtime,
    sleepDebtMinutes: plan.sleepDebtMinutes,
  };
}
