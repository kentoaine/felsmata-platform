import {
  atLocal, buildPlan, capacityFor, DEFAULT_PROFILE, placeBlocks, planDateFor,
  type Block, type CalendarEvent, type ConditionAxes, type FreeWindow, type PendingStep, type PlacementReasonKey, type RhythmPlan,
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

/** 締切からの逆算と睡眠の時刻は rhythm に任せ、その空き時間に 25 分の集中を並べる。 */
export async function buildDayPlan(input: DayPlanInput): Promise<DayPlan & { currentWindow?: FreeWindow }> {
  const date = planDateFor(input.now, input.timeZone);
  const events: CalendarEvent[] = input.events.map((event, index) => ({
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
    },
    events,
    sleep: input.sleep.map((night) => ({ ...night, source: "wearable" as const })),
    tasks: open.map((task) => ({
      id: task.id,
      title: task.title,
      remainingMinutes: remainingMinutes(task),
      ...(task.due_at === null ? {} : { dueAt: task.due_at }),
    })),
    meals: {},
  });
  const now = Date.parse(input.now);
  const hasConditionToday = input.level != null && Number.isFinite(input.score);
  const axes = hasConditionToday && input.axes ? input.axes : undefined;
  const capacity = capacityFor(input.level, input.score, axes);
  const windows = plan.slots
    .map((slot) => ({ start: Date.parse(slot.start), end: Date.parse(slot.end) }))
    .filter((window) => window.end - Math.max(window.start, now) >= 5 * MINUTE);
  const placement = placeBlocks({
    now,
    noon: atLocal(date, 12 * 60, input.timeZone),
    capacity,
    score: input.score,
    windows,
    steps: pendingSteps(open, plan),
  });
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
