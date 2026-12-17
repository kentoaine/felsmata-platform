import { FOCUS_MS } from "./focus-time.js";
import { busyBetween, firstGap, intervalsBetween, mealTimes, morningPrep, type Interval, type MealTimes } from "./day.js";
import { calendarHolds } from "./calendar-context.js";
import { allocateDeadlines } from "./deadlines.js";
import { workingIntervals } from "./slots.js";
import { resourcesCover } from "./placement.js";
import { prerequisitesPlaced, readyTaskGraph, type ScheduledWork } from "./task-dependencies.js";
import { datedWakeMinute, sleepNeed, sleepWindow, type SleepWindow } from "./sleep.js";
import { MINUTE, PLAN_DAY_START_MINUTE, addDays, atLocal, iso, localDate, parse } from "./time.js";
import type { ActionKind, FreeSlot, PlanAdjustment, RhythmInput, SlotCandidate, SlotChoice } from "./types.js";

const BLOCKS = new Set<ActionKind>(["task", "nap", "walk"]);
const MEALS = ["breakfast", "lunch", "dinner"] as const;
export function isPlanBlock(kind: ActionKind): kind is SlotChoice { return BLOCKS.has(kind); }

/** 呼出元はDBの現在値を渡す。同じtargetが重複した場合も一度だけ数える。 */
export function canonicalAdjustments(input: RhythmInput): PlanAdjustment[] {
  return [...new Map((input.adjustments ?? []).map((adjustment) => [adjustment.targetId, adjustment])).values()];
}

export interface ResolvedDay {
  window: SleepWindow;
  meals: MealTimes;
  morningPrep: Interval | null;
  preparation: Interval | null;
  charge: number | null;
  reattach: number | null;
  anchors: Map<ActionKind, PlanAdjustment>;
  cancelled: Set<ActionKind>;
  conflicts: Set<string>;
  /** 矛盾する就寝pinを隠しても、必要な睡眠を作業で埋めない。 */
  allocationEnd: number;
}

const overlaps = (a: Interval, b: Interval) => a[0] < b[1] && a[1] > b[0];
const contains = (interval: Interval, at: number) => interval[0] <= at && at < interval[1];
function anchorTime(adjustment: PlanAdjustment | undefined): number | undefined {
  if (!adjustment || adjustment.action !== "move") return undefined;
  // 取消は表示だけを止め、現在の計算で保護される睡眠・食事の枠は残す。
  const at = Date.parse(adjustment.start ?? "");
  return Number.isFinite(at) ? at : undefined;
}

export function mealIntervals(meals: MealTimes): Interval[] {
  return [[meals.breakfast, meals.breakfast + (meals.breakfastQuick ? 10 : 20) * MINUTE],
    [meals.lunch, meals.lunch + 30 * MINUTE], [meals.dinner, meals.dinner + 45 * MINUTE]];
}

/** 時刻を決める前に日付付きの意図を適用する。入力の実績やプロフィールは一切書き換えない。 */
export function resolveAdjustedDay(input: RhythmInput): ResolvedDay {
  const adjustments = canonicalAdjustments(input);
  const anchors = new Map(adjustments.filter((a) => !isPlanBlock(a.kind)).map((a) => [a.kind, a]));
  const cancelled = new Set([...anchors.values()].filter((a) => a.action === "cancel").map((a) => a.kind));
  const window = sleepWindow(input);
  const originalBedtime = window.latestBedtime;
  const preparationLead = window.latestBedtime - window.windDown;
  if (!window.wakeTodayActual && datedWakeMinute(input, input.date) === undefined) {
    window.wakeToday = anchorTime(anchors.get("wake")) ?? window.wakeToday;
  }
  window.latestBedtime = anchorTime(anchors.get("sleep")) ?? window.latestBedtime;
  window.windDown = anchorTime(anchors.get("windDown")) ?? window.latestBedtime - preparationLead;
  window.caffeineCutoff = window.latestBedtime - 6 * 60 * MINUTE;
  if (anchors.has("sleep")) {
    // 毎日の希望時刻との差を、本人の一夜だけの決定との衝突として再表示しない。
    window.planning.preferredBedtimeConflict = false;
    const baseline = window.planning.baseline.bedtimeMinute;
    if (baseline !== null) {
      const wakeDate = localDate(window.wakeTomorrow, input.timeZone);
      const onWakeDate = atLocal(wakeDate, baseline, input.timeZone);
      const habitual = onWakeDate < window.wakeTomorrow ? onWakeDate : atLocal(addDays(wakeDate, -1), baseline, input.timeZone);
      window.planning.bedtimeAdvanceMinutes = Math.max(0, Math.round((habitual - window.latestBedtime) / MINUTE));
    }
  }
  if (window.latestBedtime !== originalBedtime || anchors.has("sleep")) {
    window.planning.conflictingEventIds = [...new Set([...input.events.filter((event) => event.category !== "free" && (!event.allDay || event.fixed)
      && parse(event.start) < window.wakeTomorrow && parse(event.end) > window.latestBedtime).map((event) => event.id),
    ...window.wakeConflicts.flatMap((conflict) => conflict.eventIds)])];
  }
  window.planning.needsReplanning = window.planning.conflictingEventIds.length > 0 || window.planning.preferredBedtimeConflict
    || window.wakeConflicts.length > 0
    || window.wakeTomorrow - window.latestBedtime < (sleepNeed(input.profile) + input.profile.sleepLatencyMinutes) * MINUTE
    || window.windDown < window.wakeToday || window.windDown >= window.latestBedtime;

  const mealPins: Partial<Record<typeof MEALS[number], number>> = {};
  for (const kind of MEALS) {
    const moved = anchorTime(anchors.get(kind));
    const minute = input.mealClockMinutes?.[kind];
    if (moved !== undefined) mealPins[kind] = moved;
    else if (minute !== undefined) {
      const date = minute < PLAN_DAY_START_MINUTE ? addDays(input.date, 1) : input.date;
      mealPins[kind] = atLocal(date, minute, input.timeZone);
    }
  }
  const meals = mealTimes(input, window.wakeToday, window.windDown, window.latestBedtime, mealPins);
  const protectedMeals = mealIntervals(meals);
  const busy = busyBetween(input.events, window.wakeToday, window.wakeTomorrow);
  for (const [index, kind] of MEALS.entries()) {
    if (busy.some((interval) => overlaps(interval, protectedMeals[index]!)) && !meals.needsConfirmation.includes(kind)) {
      meals.needsConfirmation.push(kind);
    }
  }
  const from = Math.max(window.wakeToday, window.latestBedtime - 120 * MINUTE);
  const to = window.latestBedtime - 60 * MINUTE;
  const bathPin = anchorTime(anchors.get("bath"));
  const bathStart = bathPin ?? firstGap([...busy, ...protectedMeals], from, to, 30);
  const preparation: Interval | null = bathStart === null ? null : [bathStart, bathStart + 30 * MINUTE];
  const state: ResolvedDay = { window, meals, preparation, anchors, cancelled, conflicts: new Set(),
    morningPrep: morningPrep(input, window.wakeToday),
    allocationEnd: Math.min(window.windDown,
      window.wakeTomorrow - (sleepNeed(input.profile) + input.profile.sleepLatencyMinutes) * MINUTE - preparationLead),
    charge: anchorTime(anchors.get("charge")) ?? preparation?.[0] ?? null,
    reattach: anchorTime(anchors.get("reattach")) ?? preparation?.[1] ?? null };
  state.conflicts = existingAdjustmentConflicts(input, state);
  window.planning.needsReplanning ||= state.conflicts.size > 0;
  return state;
}

function blockInterval(adjustment: PlanAdjustment): Interval | null {
  const start = Date.parse(adjustment.start ?? ""), end = Date.parse(adjustment.end ?? "");
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? [start, end] : null;
}

/** 予定・食事・睡眠・別の明示pinとの衝突。Calendarの取得可否と所有権はWorkerが別途検証する。 */
export function planAdjustmentConflicts(input: RhythmInput, adjustment: PlanAdjustment): boolean {
  if (adjustment.action !== "move") return false;
  const start = Date.parse(adjustment.start ?? ""), originalStart = Date.parse(adjustment.originalStart);
  if (!Number.isFinite(start) || !Number.isFinite(originalStart) || start < parse(input.now)) return true;
  const nextInput = { ...input, adjustments: [...canonicalAdjustments(input).filter((a) => a.targetId !== adjustment.targetId), adjustment] };
  const state = resolveAdjustedDay(nextInput);
  const dayStart = atLocal(input.date, 0, input.timeZone);
  if (start < dayStart || start >= atLocal(addDays(input.date, 2), 0, input.timeZone)) return true;
  const isBlock = isPlanBlock(adjustment.kind);
  const interval = blockInterval(adjustment);
  if (isBlock) {
    const originalEnd = Date.parse(adjustment.originalEnd ?? "");
    if (!interval || !Number.isFinite(originalEnd) || originalEnd <= originalStart
      || interval[1] - interval[0] !== originalEnd - originalStart
      || (interval[1] - interval[0]) % MINUTE !== 0) return true;
  } else if (adjustment.end !== undefined || adjustment.originalEnd !== undefined) return true;
  if (state.conflicts.has(adjustment.targetId)) return true;
  const previousConflicts = resolveAdjustedDay(input).conflicts;
  // 就寝などの移動で、別に指定したpinを新たに矛盾させる場合も相談する。
  return [...state.conflicts].some((targetId) => !previousConflicts.has(targetId));
}

/** 再生成中は「時刻が過ぎた」だけでは無効にしない。後から変わった文脈との矛盾だけを見る。 */
function existingAdjustmentConflicts(input: RhythmInput, state: ResolvedDay): Set<string> {
  const conflicts = new Set<string>();
  const w = state.window;
  const dayStart = atLocal(input.date, 0, input.timeZone), dayEnd = atLocal(addDays(input.date, 2), 0, input.timeZone);
  const mealBlocks = mealIntervals(state.meals);
  const protectedBedtime = Math.min(w.latestBedtime,
    w.wakeTomorrow - (sleepNeed(input.profile) + input.profile.sleepLatencyMinutes) * MINUTE);
  const sleepBlock: Interval = [protectedBedtime, w.wakeTomorrow];
  const adjustments = canonicalAdjustments(input);
  const pins = adjustments.filter((a) => a.action === "move" && isPlanBlock(a.kind));
  const pinBlocks = pins.map((pin) => ({ pin, interval: blockInterval(pin) }));
  const busy = busyBetween(input.events, dayStart, dayEnd);
  const { rest, travel } = calendarHolds(input, w.wakeToday, state.allocationEnd, [...busy, ...mealBlocks]);
  const noTasks = [...rest, ...intervalsBetween(input.noTaskIntervals ?? [], dayStart, dayEnd)];

  const eligible = new Set(readyTaskGraph(input).tasks.map(t => t.id));
  for (let i = 0; i < pinBlocks.length; i++) {
    const { pin, interval: block } = pinBlocks[i]!;
    if (!block || block[0] < w.wakeToday || block[1] > state.allocationEnd
      || busy.some((other) => overlaps(block, other)) || travel.some(hold => overlaps(hold, block)) || mealBlocks.some((other) => overlaps(block, other))
      || (state.preparation && overlaps(block, state.preparation))) conflicts.add(pin.targetId);
    for (const other of pinBlocks.slice(i + 1)) {
      if (block && other.interval && overlaps(block, other.interval)) { conflicts.add(pin.targetId); conflicts.add(other.pin.targetId); }
    }
    if (pin.kind === "task") {
      if (block && state.morningPrep && overlaps(block, state.morningPrep)) conflicts.add(pin.targetId);
      if (block && noTasks.some(hold => overlaps(hold, block))) conflicts.add(pin.targetId);
      const task = input.tasks.find((item) => item.id === pin.taskId);
      const allocated = pinBlocks.filter((other) => other.pin.kind === "task" && other.pin.taskId === pin.taskId)
        .reduce((total, other) => total + (other.interval ? Math.floor((other.interval[1] - other.interval[0]) / FOCUS_MS) : 0), 0);
      if (!block || block[1] - block[0] < FOCUS_MS || !task || !Number.isInteger(task.remainingActions) || allocated > task.remainingActions) conflicts.add(pin.targetId);
      if (task && (!eligible.has(task.id) || (block && !resourcesCover(input, task, { start: block[0], end: block[1] })))) conflicts.add(pin.targetId);
    }
  }
  const explicitAnchors = [...state.anchors.values()].filter((a) => a.action === "move");
  for (const pin of explicitAnchors) {
    const at = anchorTime(pin);
    if (at === undefined || at < dayStart || at >= dayEnd) { conflicts.add(pin.targetId); continue; }
    if (pin.kind === "wake" && (w.wakeTodayActual || datedWakeMinute(input, input.date) !== undefined) && at !== w.wakeToday) {
      conflicts.add(pin.targetId); continue;
    }
    if (pin.kind === "sleep") {
      if (busy.some((other) => overlaps(sleepBlock, other)) || w.latestBedtime <= w.windDown || w.latestBedtime >= w.wakeTomorrow
        || w.wakeTomorrow - w.latestBedtime < (sleepNeed(input.profile) + input.profile.sleepLatencyMinutes) * MINUTE
        || mealBlocks.some((other) => overlaps(sleepBlock, other)) || (state.preparation && overlaps(sleepBlock, state.preparation))
        || (state.charge !== null && contains(sleepBlock, state.charge)) || (state.reattach !== null && contains(sleepBlock, state.reattach))
        || pinBlocks.some((other) => other.interval && overlaps(sleepBlock, other.interval))) conflicts.add(pin.targetId);
    } else if (MEALS.includes(pin.kind as typeof MEALS[number])) {
      const index = MEALS.indexOf(pin.kind as typeof MEALS[number]), block = mealBlocks[index]!;
      if (block[0] < w.wakeToday || block[1] > protectedBedtime || busy.some((other) => overlaps(block, other))
        || mealBlocks.some((other, j) => j !== index && overlaps(block, other))
        || (state.preparation && overlaps(block, state.preparation))
        || input.meals[pin.kind as typeof MEALS[number]]?.eaten) conflicts.add(pin.targetId);
    } else if (pin.kind === "bath") {
      if (!state.preparation || state.preparation[0] < w.wakeToday || state.preparation[1] > protectedBedtime
        || busy.some((other) => overlaps(state.preparation!, other))
        || mealBlocks.some((other) => overlaps(state.preparation!, other))) conflicts.add(pin.targetId);
    } else {
      if (at < w.wakeToday || at >= protectedBedtime || busy.some((other) => contains(other, at))
        || mealBlocks.some((other) => contains(other, at))
        || (pin.kind === "windDown" && (at > state.allocationEnd || at <= w.wakeToday))) conflicts.add(pin.targetId);
      for (const other of pinBlocks) {
        if (other.interval && contains(other.interval, at)) { conflicts.add(pin.targetId); conflicts.add(other.pin.targetId); }
      }
    }
  }
  if (state.charge !== null && state.reattach !== null && state.charge > state.reattach) {
    for (const kind of ["charge", "reattach"] as const) { const pin = state.anchors.get(kind); if (pin?.action === "move") conflicts.add(pin.targetId); }
  }
  if (state.preparation && state.reattach !== null && state.reattach < state.preparation[1]) {
    for (const kind of ["bath", "reattach"] as const) { const pin = state.anchors.get(kind); if (pin?.action === "move") conflicts.add(pin.targetId); }
  }
  const required = new Map(input.tasks.map(t => [t.id, t]));
  if (!pinBlocks.some(({ pin }) => !conflicts.has(pin.targetId) && pin.kind === "task" && pin.taskId && required.get(pin.taskId)?.prerequisiteTaskIds?.length)) return conflicts;
  const valid = pinBlocks.flatMap(({ pin, interval }): ScheduledWork[] => !conflicts.has(pin.targetId) && pin.kind === "task" && pin.taskId && interval
    ? [{ taskId: pin.taskId, start: interval[0], end: interval[1] }] : []);
  const { intervals } = workingIntervals(input, state, pinnedSlots(input));
  const placed = allocateDeadlines({ ...input, futureAvailability: undefined }, intervals, w.wakeTomorrow, valid,
    automaticAllocationInput(input).tasks, undefined, false).todayWork;
  const now = parse(input.now);
  for (const { pin, interval } of pinBlocks.sort((a, b) => (a.interval?.[0] ?? 0) - (b.interval?.[0] ?? 0))) {
    if (!interval || pin.kind !== "task" || conflicts.has(pin.targetId)) continue;
    const task = pin.taskId && required.get(pin.taskId);
    if (!task || !prerequisitesPlaced(task, interval[0], placed, required)) conflicts.add(pin.targetId);
    else if (interval[1] > now) placed.push({ taskId: task.id, start: Math.max(interval[0], now), end: interval[1] });
  }
  return conflicts;
}

/** 日次の提案予算。残りの行動数は触らず、取消とpinの分だけ自動割当の余地を減らす。 */
export function automaticAllocationInput(input: RhythmInput): RhythmInput {
  const withheld = new Map<string, number>();
  for (const a of canonicalAdjustments(input)) {
    if (a.kind !== "task" || !a.taskId) continue;
    const count = Math.floor((Date.parse(a.originalEnd ?? "") - Date.parse(a.originalStart)) / FOCUS_MS);
    if (count > 0) withheld.set(a.taskId, (withheld.get(a.taskId) ?? 0) + count);
  }
  return { ...input, tasks: input.tasks.map((task) => ({ ...task,
    remainingActions: Math.max(0, (Number.isFinite(task.remainingActions) ? task.remainingActions : 1) - (withheld.get(task.id) ?? 0)) })) };
}

/** 明示したブロックはAIに再選択させず、永続targetをそのまま返す。 */
export function pinnedSlots(input: RhythmInput, conflicts: Set<string> = new Set()): FreeSlot[] {
  return canonicalAdjustments(input).flatMap((a): FreeSlot[] => {
    if (a.action !== "move" || !isPlanBlock(a.kind) || conflicts.has(a.targetId)) return [];
    const interval = blockInterval(a);
    if (!interval) return [];
    const task = a.kind === "task" ? input.tasks.find((item) => item.id === a.taskId) : undefined;
    if (a.kind === "task" && !task) return [];
    const minutes = (interval[1] - interval[0]) / MINUTE;
    const candidate: SlotCandidate = { choice: a.kind, start: iso(interval[0], input.timeZone), end: iso(interval[1], input.timeZone),
      title: a.kind === "task" ? task!.title : a.kind === "nap" ? `昼寝 ${minutes}分` : `軽い散歩 ${minutes}分`,
      reason: "今日の予定として指定した時刻です", ...(task ? { taskId: task.id } : {}), evidence: [], score: 0 };
    return [{ id: a.targetId, targetId: a.targetId, start: candidate.start, end: candidate.end,
      candidates: [candidate], chosen: candidate, chosenBy: "rule" }];
  });
}

/** 同じ散歩・昼寝の取消だけを抑止し、別の時間帯は候補にできる。 */
export function cancelledOccurrence(input: RhythmInput, choice: SlotChoice, interval: Interval): boolean {
  if (choice === "task") return false; // 作業は日次予算で扱う。
  return canonicalAdjustments(input).some((a) => a.action === "cancel" && a.kind === choice
    && overlaps(interval, [Date.parse(a.originalStart), Date.parse(a.originalEnd ?? "")]));
}

export function adjustedTaskOccurrence(input: RhythmInput, taskId: string, interval: Interval): boolean {
  return canonicalAdjustments(input).some((a) => a.kind === "task" && a.taskId === taskId
    && overlaps(interval, [Date.parse(a.originalStart), Date.parse(a.originalEnd ?? "")]));
}
