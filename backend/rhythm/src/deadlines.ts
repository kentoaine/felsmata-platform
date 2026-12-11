import { canonicalAdjustments } from "./adjustments.js";
import { mergeIntervals, type Interval } from "./day.js";
import { MINUTE, ceilTo, durationJa, hm, localDate, localParts } from "./time.js";
import { remainingMinutes } from "./slots.js";
import { hasPreferences, preferredWindows, readyAt, resourcesCover, resourceWindows, schedulesUndatedWork, transition } from "./placement.js";
import { allocatedRequiredWork, deadlineOrder, readyTaskGraph, type ScheduledWork } from "./task-dependencies.js";
import type { DeadlineAllocation, RhythmInput, TaskItem } from "./types.js";

type DatedInterval = { date: string; start: number; end: number };
type DayShare = { date: string; free: DatedInterval[]; capacity: number; fixed: number };

/** Remove a consumed, reserved or task-specific excluded interval, preserving both remainders. */
function without<T extends { start: number; end: number }>(intervals: T[], start: number, end: number): T[] {
  return intervals.flatMap(interval => {
    if (end <= interval.start || interval.end <= start) return [interval];
    const pieces: T[] = [];
    if (interval.start < start) pieces.push({ ...interval, end: start });
    if (interval.end > end) pieces.push({ ...interval, start: end });
    return pieces;
  });
}

function dated(start: number, end: number, zone: string): DatedInterval[] {
  const result: DatedInterval[] = [];
  while (start < end) {
    const date = localDate(start, zone);
    let next = end;
    if (localDate(end - 1, zone) !== date) {
      // Some zones advance at midnight or skip an entire date. Find the change on the
      // instant timeline: constructing a nonexistent local 00:00 can move backwards.
      let same = start, changed = end - 1;
      while (changed - same > 1) {
        const mid = same + Math.floor((changed - same) / 2);
        if (localDate(mid, zone) === date) same = mid;
        else changed = mid;
      }
      next = changed;
    }
    result.push({ date, start, end: next });
    start = next;
  }
  return result;
}

function minutes(start: number, end: number): number {
  return Math.max(0, Math.floor((end - start) / MINUTE));
}

/** Keep only the first `limit` minutes of today's windows. Without a limit the windows are untouched. */
function withinWorkLimit(windows: DatedInterval[], limit: number | undefined): DatedInterval[] {
  if (limit === undefined) return windows;
  let left = Math.max(0, limit);
  return windows.sort((a, b) => a.start - b.start).flatMap(window => {
    const use = Math.min(left, minutes(window.start, window.end));
    left -= use;
    return use > 0 ? [{ ...window, end: window.start + use * MINUTE }] : [];
  });
}

function singleBlock(free: DatedInterval[], held: DatedInterval[], work: number): DatedInterval[] {
  if (work === 0) return [];
  const [pin] = held;
  if (!pin) {
    const fit = free.find(r => minutes(r.start, r.end) >= work);
    return fit ? [fit] : [];
  }
  if (held.length > 1) return [];
  const before = free.find(r => r.date === pin.date && r.end === pin.start);
  const after = free.find(r => r.date === pin.date && r.start === pin.end);
  const preceding = before ? Math.min(work, minutes(before.start, before.end)) : 0;
  const following = work - preceding;
  if (following > (after ? minutes(after.start, after.end) : 0)) return [];
  return [
    ...(before && preceding ? [{ ...before, start: before.end - preceding * MINUTE }] : []),
    ...(after && following ? [{ ...after, end: after.start + following * MINUTE }] : []),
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
  const estimate = task.remainingEstimated ? "仮の見積もりで残り" : "残り";
  if (due <= Date.parse(input.now)) return deadline + "の締切を過ぎています。" + estimate + durationJa(remainingMinutes(task)) + "の次の期限を相談しましょう。";
  const action = today > 0 ? "今日は" + today + "分進める案です。" : "今日の作業枠はありません。";
  const limit = !complete ? "締切までの空きは一部未確認です。"
    : unplaced > 0 ? "確認できた空きにはあと" + unplaced + "分入りません。" : "";
  return deadline + "締切、" + estimate + durationJa(remainingMinutes(task)) + "。" + action + limit;
}

export function allocateDeadlines(input: RhythmInput, todayIntervals: Interval[], nextWake: number,
  todayReservations: ScheduledWork[], automaticTasks: TaskItem[], finalAutomaticToday?: ScheduledWork[], allowPreferences = true) {
  const run = (prefer: boolean) => allocate(input, todayIntervals, nextWake, todayReservations, automaticTasks, finalAutomaticToday, prefer);
  const earliest = run(false);
  if (!allowPreferences || !hasPreferences(input)) return earliest;
  const preferred = run(true);
  const baseline = new Map(earliest.allocations.map(a => [a.taskId, a.unplacedMinutes]));
  return preferred.allocations.some(a => a.unplacedMinutes > (baseline.get(a.taskId) ?? 0)) ? earliest : preferred;
}

function allocate(input: RhythmInput, todayIntervals: Interval[], nextWake: number, todayReservations: ScheduledWork[],
  automaticTasks: TaskItem[], finalAutomaticToday: ScheduledWork[] | undefined, prefer: boolean) {
  const horizon = input.futureAvailability;
  const now = Date.parse(input.now);
  const coverageEnd = horizon ? Date.parse(horizon.knownThrough) : nextWake;
  const knownThrough = Number.isFinite(coverageEnd) ? coverageEnd : now;
  const futureFrom = Math.max(nextWake, now);
  const futureDays = (start: number, end: number) => dated(start, end, input.timeZone).filter(r => r.date > input.date);
  const futureRange = (range: {start: string; end: string}): Interval => [
    Math.max(Date.parse(range.start), futureFrom), Math.min(Date.parse(range.end), knownThrough)];
  const future = mergeIntervals((horizon?.intervals ?? []).map(futureRange).filter(([start, end]) => start < end));
  let pool = [
    ...withinWorkLimit(todayIntervals.map(([s, end]) => ({ date: input.date, start: Math.max(s, ceilTo(now, 5)), end }))
      .filter(window => minutes(window.start, window.end) >= 20), input.todayWorkLimitMinutes),
    ...future.flatMap(([start, end]) => futureDays(start, end)),
  ];
  const fixed = todayReservations.map(r => ({ ...r, date: input.date, start: Math.max(r.start, now) }));
  for (const reservation of horizon?.reserved ?? []) {
    const [start, end] = futureRange(reservation);
    if (end <= start || !Number.isFinite(start + end)) continue;
    fixed.push(...futureDays(start, end).map(range => ({ ...range, taskId: reservation.taskId })));
  }
  for (const r of fixed) if (r.end > r.start) pool = without(pool, r.start, r.end);
  const capacity = pool;
  const exclusions = [
    ...canonicalAdjustments(input).filter(a => a.kind === "task").map(a => ({
      taskId: a.taskId, start: Date.parse(a.originalStart), end: Date.parse(a.originalEnd ?? "") })),
    ...(horizon?.excluded ?? []).map(r => ({ taskId: r.taskId, start: Date.parse(r.start), end: Date.parse(r.end) })),
  ].filter(r => r.end > r.start);
  const includeUndated = schedulesUndatedWork(input);
  const tasks = readyTaskGraph(input).tasks.filter(t => !t.dueAt || Number.isFinite(Date.parse(t.dueAt)));
  const ordered = deadlineOrder(tasks, includeUndated, prefer ? transition : undefined).filter(({ task }) => remainingMinutes(task) > 0);
  const prerequisites = new Set(tasks.flatMap(task => task.prerequisiteTaskIds ?? []));
  const completions = new Map(tasks.filter(task => task.remainingMinutes === 0).map(task => [task.id, -Infinity]));
  const ancestors = new Map<string, Set<string>>();
  const bookings: ScheduledWork[] = [...fixed];
  const todayCaps = new Map(automaticTasks.map(task => [task.id, remainingMinutes(task)]));
  const allocations: DeadlineAllocation[] = [];
  const todayWork: ScheduledWork[] = [];
  const assigned = finalAutomaticToday?.slice();
  for (const { task, due: inheritedDue } of ordered) {
    const due = task.dueAt ? Date.parse(task.dueAt) : Number.isFinite(inheritedDue) ? inheritedDue : nextWake;
    const complete = due <= knownThrough;
    ancestors.set(task.id, new Set((task.prerequisiteTaskIds ?? []).flatMap(id => [id, ...(ancestors.get(id) ?? [])])));
    const ready = readyAt(task, completions);
    const placed: Interval[] = [];
    let remaining = Math.ceil(remainingMinutes(task));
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
      const held = Math.min(remaining, merged.reduce((sum, [s, e]) => sum + minutes(s, e), 0));
      if (held > 0) byDate.set(date, held);
      remaining -= held;
    }
    let possible = resourceWindows(input, task, pool.map(r => ({ ...r, start: Math.max(r.start, ready), end: Math.min(r.end, due) }))
      .filter(r => r.start < r.end));
    for (const r of exclusions) if (r.taskId === task.id) possible = without(possible, r.start, r.end);
    if (prefer && !reservations.length) possible = preferredWindows(input, task, possible, remaining, bookings);
    if (task.splittable === false) {
      const eligible = possible.filter(r => r.date !== input.date || (todayCaps.get(task.id) ?? 0) >= remaining);
      possible = singleBlock(eligible, reservations, remaining);
    }
    const byDay = new Map<string, DayShare>();
    for (const r of possible) {
      const capacity = minutes(r.start, r.end);
      if (!capacity) continue;
      const day = byDay.get(r.date) ?? { date: r.date, free: [], capacity: 0, fixed: byDate.get(r.date) ?? 0 };
      day.free.push(r); day.capacity += capacity; byDay.set(r.date, day);
    }
    const today = byDay.get(input.date);
    if (today) today.capacity = Math.min(today.capacity, todayCaps.get(task.id) ?? 0);
    const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
    // Until the full calendar is known, pace the proposal over civil days; only show checked intervals.
    if (input.futureAvailability && task.dueAt && !complete && inheritedDue > knownThrough && task.splittable !== false) {
      const dueDate = localDate(due, input.timeZone);
      const calendarDays = Math.max(1, 1 + (Date.parse(dueDate) - Date.parse(input.date)) / 86400000);
      const dailyLimit = Math.ceil(remainingMinutes(task) / calendarDays);
      for (const day of days) day.capacity = Math.min(day.capacity, Math.max(0, dailyLimit - day.fixed));
    }
    const shares = prerequisites.has(task.id) || task.minBlockMinutes ? days.map(day => day.capacity) : dailyShares(days, remaining);
    for (const [index, day] of days.entries()) {
      let share = Math.min(remaining, shares[index]!);
      for (const r of day.free) {
        if (share <= 0) break;
        const minimum = task.splittable === false ? 1 : Math.min(task.minBlockMinutes ?? 1, remaining);
        let use = Math.min(share, minutes(r.start, r.end));
        if (use < remaining && remaining - use < minimum) use = remaining - minimum;
        if (use < minimum) continue;
        const end = r.start + use * MINUTE;
        remaining -= use;
        byDate.set(day.date, (byDate.get(day.date) ?? 0) + use);
        pool = without(pool, r.start, end);
        placed.push([r.start, end]);
        bookings.push({ taskId: task.id, start: r.start, end });
        if (day.date === input.date) todayWork.push({ taskId: task.id, start: r.start, end });
        else if (assigned && use > 0) assigned.push({ taskId: task.id, start: r.start, end });
        share -= use;
      }
    }
    if (!remaining && allocatedRequiredWork(task, placed)) completions.set(task.id, Math.max(...placed.map(r => r[1])));
    if (!task.dueAt) continue;
    const todayMinutes = byDate.get(input.date) ?? 0;
    allocations.push({ taskId: task.id, dueAt: task.dueAt!, remainingMinutes: remainingMinutes(task), todayMinutes,
      days: [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, minutes: value })),
      unplacedMinutes: remaining, horizonComplete: complete, remainingEstimated: task.remainingEstimated === true,
      reason: explanation(task, todayMinutes, remaining, complete, input) });
  }
  const eligible = new Set(tasks.map(task => task.id));
  const blocked = input.tasks.filter(t => !eligible.has(t.id) && t.dueAt && Number.isFinite(Date.parse(t.dueAt)) && remainingMinutes(t) > 0)
    .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!) || (a.priority ?? 2) - (b.priority ?? 2) || a.id.localeCompare(b.id));
  for (const task of blocked) {
    const dueAt = task.dueAt!;
    const remaining = remainingMinutes(task);
    const complete = Date.parse(dueAt) <= knownThrough;
    allocations.push({ taskId: task.id, dueAt, remainingMinutes: remaining, todayMinutes: 0, days: [],
      unplacedMinutes: remaining, horizonComplete: complete, remainingEstimated: task.remainingEstimated === true,
      reason: task.waitingOnOthers ? "相手の対応を待っているため、作業時間はまだ配置していません。"
        : "先に終える作業を確認できるまで、作業時間は未配置です。" });
  }
  if (assigned) {
    // Deferring a task affects the whole task. Keep tasks with accepted moves out of this choice.
    const pinned = new Set((horizon?.reserved ?? []).map(r => r.taskId));
    for (const a of canonicalAdjustments(input)) if (a.action === "move" && a.taskId) pinned.add(a.taskId);
    const confirmed = new Set(tasks.filter(t => !t.remainingEstimated).map(t => t.id));
    for (const a of allocations) {
      const due = Date.parse(a.dueAt);
      if (!a.unplacedMinutes || !a.horizonComplete || !confirmed.has(a.taskId) || due <= now) continue;
      const disallowed = exclusions.filter(r => r.taskId === a.taskId);
      const totals = new Map<string, number>();
      const task = tasks.find(t => t.id === a.taskId)!;
      const ready = readyAt(task, completions);
      for (const work of assigned) {
        if (work.taskId === a.taskId || pinned.has(work.taskId) || ancestors.get(a.taskId)?.has(work.taskId)) continue;
        const start = Math.max(now, ready, work.start), end = Math.min(due, work.end);
        if (start >= end) continue;
        let usable = [{ start, end }];
        for (const r of disallowed) usable = without(usable, r.start, r.end);
        usable = resourceWindows(input, task, usable);
        const n = usable.reduce((sum, r) => sum + minutes(r.start, r.end), 0);
        if (n > 0) totals.set(work.taskId, (totals.get(work.taskId) ?? 0) + n);
      }
      a.competingWork = [...totals].map(([taskId, minutes]) => ({ taskId, minutes }))
        .sort((left, right) => right.minutes - left.minutes || left.taskId.localeCompare(right.taskId));
    }
  }
  return { todayWork, allocations, capacity, held: fixed };
}
