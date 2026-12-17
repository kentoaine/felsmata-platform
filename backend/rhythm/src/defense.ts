import { butchingCandidates, type ButchingCandidate } from "./butching.js";
import { conditionCapacity, type ConditionCapacity } from "./condition.js";
import type { Interval } from "./day.js";
import type { allocateDeadlines } from "./deadlines.js";
import { assessLoad, type LoadAssessment } from "./overload.js";
import { protectFree, type ProtectedDay, type ProtectionPolicy } from "./protection.js";
import type { SleepWindow } from "./sleep.js";
import { iso, parse } from "./time.js";
import type { DeadlineAllocation, RhythmInput, TaskItem } from "./types.js";

export interface ProtectedBlock {
  kind: "sleep" | "leisure" | "margin";
  start: string;
  end: string;
}

export interface LifeDefense {
  policy: Pick<ProtectionPolicy, "leisureMinutes" | "bufferRatio">;
  condition: ConditionCapacity;
  protectedToday: ProtectedBlock[];
  deferredHeavyTaskIds: string[];
  load: LoadAssessment;
  butching: ButchingCandidate[];
}

interface DayShield {
  policy: LifeDefense["policy"];
  condition: ConditionCapacity;
  day: ProtectedDay;
}

export function dayShield(input: RhythmInput, window: SleepWindow, free: Interval[]): DayShield | undefined {
  if (!input.protection) return undefined;
  const { leisureMinutes, bufferRatio, signals } = input.protection;
  const policy = { leisureMinutes, bufferRatio };
  const condition = conditionCapacity({
    sleepDebtMinutes: window.wakeTodayActual ? window.debt : null,
    hrv: signals?.hrv ?? { today: null, baseline: [] },
    restingHr: signals?.restingHr ?? { today: null, baseline: [] },
    selfRating: signals?.selfRating ?? null,
    ...(signals?.bodySign ? { bodySign: signals.bodySign } : {}),
  });
  return { policy, condition, day: protectFree(free, policy, condition.factor, parse(input.now)) };
}

function protectedBlocks(window: SleepWindow, day: ProtectedDay, timeZone: string): ProtectedBlock[] {
  const blocks: { kind: ProtectedBlock["kind"]; start: number; end: number }[] = [
    { kind: "sleep", start: window.latestBedtime, end: window.wakeTomorrow },
  ];
  for (const kind of ["leisure", "margin"] as const) {
    for (const [start, end] of day[kind]) blocks.push({ kind, start, end });
  }
  return blocks.sort((a, b) => a.start - b.start || a.end - b.end || a.kind.localeCompare(b.kind))
    .map(({ kind, start, end }) => ({ kind, start: iso(start, timeZone), end: iso(end, timeZone) }));
}

export function buildLifeDefense({ input, shield, window, forecast, deadlineAllocations, deferred, whatIf }: {
  input: RhythmInput;
  shield: DayShield;
  window: SleepWindow;
  forecast: ReturnType<typeof allocateDeadlines> | undefined;
  deadlineAllocations: DeadlineAllocation[] | undefined;
  deferred: string[];
  whatIf: (tasks: TaskItem[]) => DeadlineAllocation[];
}): LifeDefense {
  const now = parse(input.now);
  const horizon = input.futureAvailability ? Date.parse(input.futureAvailability.knownThrough) : now;
  const knownThrough = Number.isFinite(horizon) ? horizon : now;
  const allocations = forecast && deadlineAllocations;
  const load = assessLoad({
    now, knownThrough, tasks: input.tasks, capacity: forecast?.capacity ?? [], held: forecast?.held ?? [], allocations,
  });
  const butching = load.level === "overload" && allocations
    ? butchingCandidates({ now, knownThrough, tasks: input.tasks, events: input.events, timeZone: input.timeZone,
      todayCapacity: input.todayCapacity, futureCapacity: input.futureCapacity, allocations, whatIf })
    : [];
  return {
    policy: shield.policy,
    condition: shield.condition,
    protectedToday: protectedBlocks(window, shield.day, input.timeZone),
    deferredHeavyTaskIds: deferred,
    load, butching,
  };
}
