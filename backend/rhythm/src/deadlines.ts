import { canonicalAdjustments } from "./adjustments.js";
import { datedIntervals, mergeIntervals, withoutInterval, type DatedInterval, type Interval } from "./day.js";
import { breakAfter, FOCUS_MS, focusSlots, STANDARD_CAPACITY } from "./focus-time.js";
import { MINUTE, calendarDaysBetween, hm, localDate, localParts } from "./time.js";
import { remainingActions } from "./slots.js";
import { hasPreferences, preferredWindows, readyAt, resourcesCover, resourceWindows, schedulesUndatedWork, transition } from "./placement.js";
import { allocatedRequiredWork, deadlineOrder, readyTaskGraph, type ScheduledWork } from "./task-dependencies.js";
import type { DeadlineAllocation, RhythmInput, TaskItem } from "./types.js";

type DayShare = { date: string; free: DatedInterval[]; capacity: number; fixed: number };

function wholeSlots(start: number, end: number): number {
  return Math.max(0, Math.floor((end - start) / FOCUS_MS));
}

function singleBlock(free: DatedInterval[], held: DatedInterval[], work: number): DatedInterval[] {
  if (work === 0) return [];
  const [pin] = held;
  if (!pin) {
    const fit = free.find(r => wholeSlots(r.start, r.end) >= work);
    return fit ? [fit] : [];
  }
  if (held.length > 1) return [];
  const before = free.find(r => r.date === pin.date && r.end === pin.start);
  const after = free.find(r => r.date === pin.date && r.start === pin.end);
  const preceding = before ? Math.min(work, wholeSlots(before.start, before.end)) : 0;
  const following = work - preceding;
  if (following > (after ? wholeSlots(after.start, after.end) : 0)) return [];
  return [
    ...(before && preceding ? [{ ...before, start: before.end - preceding * FOCUS_MS }] : []),
    ...(after && following ? [{ ...after, end: after.start + following * FOCUS_MS }] : []),
  ];
}

/** Find an even daily share, redistributing any portion that does not fit on a given day. */
function dailyShares(days: DayShare[], work: number): number[] {
  const availableAt = (day: DayShare, ceiling: number) => Math.max(0, Math.min(day.capacity, ceiling - day.fixed));
  const total = Math.min(work, days.reduce((sum, day) => sum + day.capacity, 0));
  let low = 0;
  let high = work + Math.max(0, ...days.map(day => day.fixed));
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (days.reduce((sum, day) => sum + availableAt(day, mid), 0) < total) low = mid + 1;
    else high = mid;
  }
  const result = days.map(day => availableAt(day, Math.max(0, low - 1)));
  let left = total - result.reduce((sum, value) => sum + value, 0);
  for (let index = 0; index < days.length && left > 0; index++) {
    if (result[index]! < availableAt(days[index]!, low)) { result[index]!++; left--; }
  }
  return result;
}

function explanation(task: TaskItem, today: number, unplaced: number, complete: boolean, input: RhythmInput): string {
  const due = Date.parse(task.dueAt!);
  const p = localParts(due, input.timeZone);
  const deadline = p.month + "/" + p.day + " " + hm(due, input.timeZone);
  const left = (task.provisional ? "仮の案で残り" : "残り") + remainingActions(task) + "個";
  if (due <= Date.parse(input.now)) return deadline + "の締切を過ぎています。" + left + "の次の期限を相談しましょう。";
  const action = today > 0 ? "今日は" + today + "個進める案です。" : "今日の作業枠はありません。";
  const limit = !complete ? "締切までの空きは一部未確認です。"
    : unplaced > 0 ? "確認できた空きにはあと" + unplaced + "個入りません。" : "";
  return deadline + "締切、" + left + "。" + action + limit;
}

export function allocateDeadlines(input: RhythmInput, todayIntervals: Interval[], nextWake: number,
  todayReservations: ScheduledWork[], automaticTasks: TaskItem[], finalAutomaticToday?: ScheduledWork[], allowPreferences = true) {
  const run = (prefer: boolean) => allocate(input, todayIntervals, nextWake, todayReservations, automaticTasks, finalAutomaticToday, prefer);
  const earliest = run(false);
  if (!allowPreferences || !hasPreferences(input)) return earliest;
  const preferred = run(true);
  const baseline = new Map(earliest.allocations.map(a => [a.taskId, a.unplacedActions]));
  return preferred.allocations.some(a => a.unplacedActions > (baseline.get(a.taskId) ?? 0)) ? earliest : preferred;
}

function allocate(input: RhythmInput, todayIntervals: Interval[], nextWake: number, todayReservations: ScheduledWork[],
  automaticTasks: TaskItem[], finalAutomaticToday: ScheduledWork[] | undefined, prefer: boolean) {
  const horizon = input.futureAvailability;
  const now = Date.parse(input.now);
  const coverageEnd = horizon ? Date.parse(horizon.knownThrough) : nextWake;
  const knownThrough = Number.isFinite(coverageEnd) ? coverageEnd : now;
  const futureFrom = Math.max(nextWake, now);
  const futureDays = (start: number, end: number) => datedIntervals(start, end, input.timeZone).filter(r => r.date > input.date);
  const futureRange = (range: {start: string; end: string}): Interval => [
    Math.max(Date.parse(range.start), futureFrom), Math.min(Date.parse(range.end), knownThrough)];
  const future = mergeIntervals((horizon?.intervals ?? []).map(futureRange).filter(([start, end]) => start < end));
  let pool = [
    ...mergeIntervals(todayIntervals).map(([s, end]) => ({ date: input.date, start: Math.max(s, now), end }))
      .filter(window => window.start + FOCUS_MS <= window.end),
    ...future.flatMap(([start, end]) => futureDays(start, end)),
  ];
  const fixed = todayReservations.map(r => ({ ...r, date: input.date, start: Math.max(r.start, now) }));
  for (const reservation of horizon?.reserved ?? []) {
    const [start, end] = futureRange(reservation);
    if (end <= start || !Number.isFinite(start + end)) continue;
    fixed.push(...futureDays(start, end).map(range => ({ ...range, taskId: reservation.taskId })));
  }
  const pace = (date: string) => (date === input.date ? input.todayCapacity : input.futureCapacity) ?? STANDARD_CAPACITY;
  const used = new Map<string, number>();
  for (const date of new Set(fixed.map(r => r.date))) {
    const held = mergeIntervals(fixed.filter(r => r.date === date && r.end > r.start).map((r): Interval => [r.start, r.end]));
    let count = 0;
    for (const [start, end] of held) {
      count += wholeSlots(start, end);
      const indivisible = fixed.some(r => r.date === date && r.end === end
        && input.tasks.some(t => t.id === r.taskId && t.splittable === false));
      pool = withoutInterval(pool, { start, end: indivisible ? end : end + breakAfter(count, pace(date)) * MINUTE });
    }
    used.set(date, count);
  }
  const capacity = [...new Set(pool.map(w => w.date))].flatMap(date =>
    focusSlots(pool.filter(w => w.date === date), pace(date), used.get(date)));
  const exclusions = [
    ...canonicalAdjustments(input).filter(a => a.kind === "task").map(a => ({
      taskId: a.taskId, start: Date.parse(a.originalStart), end: Date.parse(a.originalEnd ?? "") })),
    ...(horizon?.excluded ?? []).map(r => ({ taskId: r.taskId, start: Date.parse(r.start), end: Date.parse(r.end) })),
  ].filter(r => r.end > r.start);
  const includeUndated = schedulesUndatedWork(input);
  const tasks = readyTaskGraph(input).tasks.filter(t => !t.dueAt || Number.isFinite(Date.parse(t.dueAt)));
  const ordered = deadlineOrder(tasks, includeUndated, prefer ? transition : undefined).filter(({ task }) => remainingActions(task) > 0);
  const prerequisites = new Set(tasks.flatMap(task => task.prerequisiteTaskIds ?? []));
  const completions = new Map(tasks.filter(task => task.remainingActions === 0).map(task => [task.id, -Infinity]));
  const ancestors = new Map<string, Set<string>>();
  const bookings: ScheduledWork[] = [...fixed];
  const todayCaps = new Map(automaticTasks.map(task => [task.id, remainingActions(task)]));
  const allocations: DeadlineAllocation[] = [];
  const availableByTask = new Map<string, number[]>();
  const todayWork: ScheduledWork[] = [];
  const assigned = finalAutomaticToday?.slice();
  for (const { task, due: inheritedDue } of ordered) {
    const deadline = task.dueAt ? Date.parse(task.dueAt) : Number.isFinite(inheritedDue) ? inheritedDue : nextWake;
    const complete = deadline <= knownThrough;
    const due = task.workUntil ? Math.min(deadline, Date.parse(task.workUntil)) : deadline;
    ancestors.set(task.id, new Set((task.prerequisiteTaskIds ?? []).flatMap(id => [id, ...(ancestors.get(id) ?? [])])));
    const ready = readyAt(task, completions);
    const placed: Interval[] = [];
    let remaining = remainingActions(task);
    const byDate = new Map<string, number>();
    const reservations: DatedInterval[] = [];
    // Coalesce retransmitted or overlapping reservations for this task before debiting its work.
    for (const date of [...new Set(fixed.filter(r => r.taskId === task.id).map(r => r.date))].sort()) {
      const ranges = fixed.filter(r => r.taskId === task.id && r.date === date && r.end > r.start && r.start >= ready && r.start < due
        && resourcesCover(input, task, r))
        .map((r): Interval => [r.start, Math.min(r.end, due)]);
      const merged = mergeIntervals(ranges);
      placed.push(...merged);
      if (task.splittable === false) reservations.push(...merged.map(([start, end]) => ({ date, start, end })));
      const held = Math.min(remaining, merged.reduce((sum, [s, e]) => sum + wholeSlots(s, e), 0));
      if (held > 0) byDate.set(date, held);
      remaining -= held;
    }
    let possible = resourceWindows(input, task, pool.map(r => ({ ...r, start: Math.max(r.start, ready), end: Math.min(r.end, due) }))
      .filter(r => r.start < r.end));
    for (const r of exclusions) if (r.taskId === task.id) possible = withoutInterval(possible, r);
    if (prefer && !reservations.length) possible = preferredWindows(input, task, possible, remaining, bookings);
    if (task.splittable === false) {
      const eligible = possible.filter(r => r.date !== input.date || (todayCaps.get(task.id) ?? 0) >= remaining);
      possible = singleBlock(eligible, reservations, remaining);
    }
    const byDay = new Map<string, DayShare>();
    for (const r of possible) {
      if (r.start + FOCUS_MS > r.end) continue;
      const day = byDay.get(r.date) ?? { date: r.date, free: [], capacity: 0, fixed: byDate.get(r.date) ?? 0 };
      day.free.push(r);
      byDay.set(r.date, day);
    }
    for (const day of byDay.values()) {
      const taken = used.get(day.date) ?? 0;
      const policy = pace(day.date);
      if (task.splittable === false) {
        day.capacity = taken + remaining <= policy.maxFocusBlocks ? remaining : 0;
      } else {
        day.free = focusSlots(day.free, policy, taken);
        day.capacity = day.free.length;
      }
    }
    // 先の締切を配ったあと、自分の予約を含めて使える枠。今日の必要数で切る前に数える。
    const available = new Map(byDate);
    for (const day of byDay.values()) if (day.capacity) available.set(day.date, day.fixed + day.capacity);
    availableByTask.set(task.id, [...available].sort(([a], [b]) => a.localeCompare(b)).map(([, count]) => count));
    const today = byDay.get(input.date);
    if (today) today.capacity = Math.min(today.capacity, todayCaps.get(task.id) ?? 0);
    const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    // Until the full calendar is known, pace the proposal over civil days; only show checked intervals.
    if (input.futureAvailability && task.dueAt && !complete && inheritedDue > knownThrough && task.splittable !== false) {
      const dueDate = localDate(due, input.timeZone);
      const calendarDays = Math.max(1, 1 + calendarDaysBetween(input.date, dueDate));
      const dailyLimit = Math.ceil(remainingActions(task) / calendarDays);
      for (const day of days) day.capacity = Math.min(day.capacity, Math.max(0, dailyLimit - day.fixed));
    }
    const shares = prerequisites.has(task.id) ? days.map(day => day.capacity) : dailyShares(days, remaining);
    for (const [index, day] of days.entries()) {
      let share = Math.min(remaining, shares[index]!);
      for (const r of day.free) {
        if (share <= 0) break;
        const use = Math.min(share, wholeSlots(r.start, r.end));
        const end = r.start + use * FOCUS_MS;
        remaining -= use;
        byDate.set(day.date, (byDate.get(day.date) ?? 0) + use);
        const count = (used.get(day.date) ?? 0) + use;
        used.set(day.date, count);
        pool = withoutInterval(pool, { start: r.start, end: end + breakAfter(count, pace(day.date)) * MINUTE });
        placed.push([r.start, end]);
        bookings.push({ taskId: task.id, start: r.start, end });
        if (day.date === input.date) todayWork.push({ taskId: task.id, start: r.start, end });
        else if (assigned && use > 0) assigned.push({ taskId: task.id, start: r.start, end });
        share -= use;
      }
    }
    if (!remaining && allocatedRequiredWork(task, placed)) completions.set(task.id, Math.max(...placed.map(r => r[1])));
    if (!task.dueAt) continue;
    const todayActions = byDate.get(input.date) ?? 0;
    allocations.push({ taskId: task.id, dueAt: task.dueAt!, remainingActions: remainingActions(task), todayActions,
      days: [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, actionCount: value })),
      unplacedActions: remaining, horizonComplete: complete, provisional: task.provisional === true,
      reason: explanation(task, todayActions, remaining, complete, input) });
  }
  const eligible = new Set(tasks.map(task => task.id));
  const blocked = input.tasks.filter(t => !eligible.has(t.id) && t.dueAt && Number.isFinite(Date.parse(t.dueAt)) && remainingActions(t) > 0)
    .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!) || (a.priority ?? 2) - (b.priority ?? 2) || a.id.localeCompare(b.id));
  for (const task of blocked) {
    const dueAt = task.dueAt!;
    const remaining = remainingActions(task);
    const complete = Date.parse(dueAt) <= knownThrough;
    allocations.push({ taskId: task.id, dueAt, remainingActions: remaining, todayActions: 0, days: [],
      unplacedActions: remaining, horizonComplete: complete, provisional: task.provisional === true,
      reason: task.waitingOnOthers ? "相手の対応を待っているため、行動はまだ配置していません。"
        : "先に終える作業を確認できるまで、行動は未配置です。" });
  }
  if (assigned) {
    // Deferring a task affects the whole task. Keep tasks with accepted moves out of this choice.
    const pinned = new Set((horizon?.reserved ?? []).map(r => r.taskId));
    for (const a of canonicalAdjustments(input)) if (a.action === "move" && a.taskId) pinned.add(a.taskId);
    const confirmed = new Set(tasks.filter(t => !t.provisional).map(t => t.id));
    for (const a of allocations) {
      const due = Date.parse(a.dueAt);
      if (!a.unplacedActions || !a.horizonComplete || !confirmed.has(a.taskId) || due <= now) continue;
      const disallowed = exclusions.filter(r => r.taskId === a.taskId);
      const totals = new Map<string, number>();
      const task = tasks.find(t => t.id === a.taskId)!;
      const ready = readyAt(task, completions);
      for (const work of assigned) {
        if (work.taskId === a.taskId || pinned.has(work.taskId) || ancestors.get(a.taskId)?.has(work.taskId)) continue;
        const start = Math.max(now, ready, work.start), end = Math.min(due, work.end);
        if (start >= end) continue;
        let usable = [{ start, end }];
        for (const r of disallowed) usable = withoutInterval(usable, r);
        usable = resourceWindows(input, task, usable);
        const n = usable.reduce((sum, r) => sum + wholeSlots(r.start, r.end), 0);
        if (n > 0) totals.set(work.taskId, (totals.get(work.taskId) ?? 0) + n);
      }
      a.competingWork = [...totals].map(([taskId, actionCount]) => ({ taskId, actionCount }))
        .sort((left, right) => right.actionCount - left.actionCount || left.taskId.localeCompare(right.taskId));
    }
  }
  return { todayWork, allocations, capacity, held: fixed, availableByTask };
}
