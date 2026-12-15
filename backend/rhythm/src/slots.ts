import { busyBetween, gaps, intervalsBetween, type Interval, type MealTimes } from "./day.js";
import { calendarHolds } from "./calendar-context.js";
import { MINUTE, atLocal, ceilTo, durationJa, iso, localMinuteOfDay, localParts, parse } from "./time.js";
import { schedulesUndatedWork } from "./placement.js";
import { allocatedRequiredWork, prerequisitesPlaced, type ScheduledWork } from "./task-dependencies.js";
import { dayShield } from "./defense.js";
import { weatherFreshness } from "./freshness.js";
import { lastNight } from "./sleep.js";
import { adjustedTaskOccurrence, cancelledOccurrence, canonicalAdjustments, type ResolvedDay } from "./adjustments.js";
import type { FreeSlot, RhythmInput, SlotCandidate, TaskItem } from "./types.js";

const MIN_SLOT_MINUTES = 20;
const NAP_MINUTES = 20;
export const NAP_DEBT_MINUTES = 60;
const WALK_MINUTES = 20;
const TASK_BLOCK_MAX = 50;
export const DEFAULT_TASK_MINUTES = 25;

export function napInterval(input: Pick<RhythmInput, "date" | "timeZone" | "profile" | "now">, [from, to]: Interval): Interval | undefined {
  const { date, timeZone, profile } = input;
  const start = Math.max(from, ceilTo(parse(input.now), 5), atLocal(date, 12 * 60, timeZone));
  const end = start + NAP_MINUTES * MINUTE;
  if (start > atLocal(date, profile.napLatestStartMinute, timeZone) || end > to) return;
  return [start, end];
}

export function remainingMinutes(task: TaskItem): number {
  return typeof task.remainingMinutes === "number" && Number.isFinite(task.remainingMinutes)
    ? Math.max(0, task.remainingMinutes) : DEFAULT_TASK_MINUTES;
}

/** 起床から寝る準備までの、予定と食事に埋まっていない時間。 */
export function freeIntervals(input: RhythmInput, wakeToday: number, windDown: number, meals: MealTimes, preparation: Interval[] = []): Interval[] {
  const busy: Interval[] = [
    ...busyBetween(input.events, wakeToday, windDown),
    [meals.breakfast, meals.breakfast + (meals.breakfastQuick ? 10 : 20) * MINUTE],
    [meals.lunch, meals.lunch + 30 * MINUTE],
    [meals.dinner, meals.dinner + 45 * MINUTE],
  ];
  const { rest, travel } = calendarHolds(input, wakeToday, windDown, busy);
  const noTasks = intervalsBetween(input.noTaskIntervals ?? [], wakeToday, windDown);
  return gaps([...busy, ...noTasks, ...rest, ...travel, ...preparation], wakeToday, windDown, MIN_SLOT_MINUTES);
}

export function workingIntervals(input: RhythmInput, resolved: ResolvedDay, pins: FreeSlot[]) {
  const reserved: Interval[] = pins.map(pin => [parse(pin.start), parse(pin.end)]);
  if (resolved.morningPrep) reserved.push(resolved.morningPrep);
  if (resolved.preparation) reserved.push(resolved.preparation);
  const free = freeIntervals(input, resolved.window.wakeToday, resolved.allocationEnd, resolved.meals, reserved);
  const shield = dayShield(input, resolved.window, free);
  return { intervals: shield?.day.work ?? free, shield };
}

interface CandidateContext {
  input: RhythmInput;
  debt: number;
  napOffered: boolean;
  taskRemaining: Map<string, number>;
  enhanced: boolean;
  required: Map<string, TaskItem>;
  work: ScheduledWork[];
}

function dueLabel(task: TaskItem, timeZone: string): string | null {
  if (!task.dueAt) return null;
  const p = localParts(parse(task.dueAt), timeZone);
  return `${p.month}/${p.day}`;
}

function taskScore(task: TaskItem, now: number): number {
  if (!task.dueAt) return 1.5;
  const days = (parse(task.dueAt) - now) / (24 * 60 * MINUTE);
  if (days <= 2) return 4;
  if (days <= 7) return 2.5;
  return 1.5;
}

function candidatesFor([start, end]: Interval, ctx: CandidateContext, plannedTask?: string | null, reasons?: Map<string, string>): SlotCandidate[] {
  const { input, debt } = ctx;
  const tz = input.timeZone;
  const length = (end - start) / MINUTE;
  const minute = localMinuteOfDay(start, tz);
  const now = parse(input.now);
  const result: SlotCandidate[] = [];

  // 昼寝: 寝不足の日の昼過ぎだけ。10〜20分（Brooks & Lack 2006）。1日1回。
  const nap = !ctx.napOffered && debt >= NAP_DEBT_MINUTES ? napInterval(input, [start, end]) : undefined;
  if (nap && nap[0] === start && !cancelledOccurrence(input, "nap", nap)) {
    const record = lastNight(input);
    const slept = record ? (record.asleepMinutes ?? (parse(record.end) - parse(record.start)) / MINUTE) : null;
    result.push({
      choice: "nap", start: iso(start, tz), end: iso(nap[1], tz), title: `昼寝 ${NAP_MINUTES}分`,
      reason: slept ? `昨夜は${durationJa(slept)}だったから` : "昨夜の睡眠が短かったから",
      evidence: ["brooksLack2006", "vanDongen2003"], score: 3 + Math.min(debt, 180) / 180,
    });
    ctx.napOffered = true;
  }

  // 作業: 締切の近いものから前倒しで。夜に回して睡眠を削らないため。
  const previous = !ctx.enhanced && !plannedTask ? (input.previousWork ?? []).map(work => ({
    taskId: work.taskId, start: Date.parse(work.start), end: Date.parse(work.end),
  })).filter(work => start <= work.start && work.start < work.end && work.end <= end)
    .sort((a, b) => a.start - b.start || a.taskId.localeCompare(b.taskId)) : [];
  const tasks = input.tasks.filter(t => plannedTask === undefined || (plannedTask === null ? !ctx.enhanced && !t.dueAt : t.id === plannedTask));
  const offer = tasks.flatMap(task => {
    const prior = !task.dueAt && previous.find(work => work.taskId === task.id);
    const at = prior ? prior.start : start;
    const due = task.dueAt ? parse(task.dueAt) : Infinity;
    if (!prerequisitesPlaced(task, at, ctx.work, ctx.required)) return [];
    const remaining = ctx.taskRemaining.get(task.id) ?? remainingMinutes(task);
    const minimum = Math.min(task.minBlockMinutes ?? 1, remaining);
    const capacity = Math.floor((Math.min(end, due, prior ? prior.end : Infinity) - at) / MINUTE);
    const limit = task.splittable === false || task.id === plannedTask ? remaining : Math.max(TASK_BLOCK_MAX, minimum);
    let block = Math.min(capacity, limit, remaining);
    if (task.splittable !== false && block < remaining && remaining - block < minimum)
      block = capacity >= remaining ? remaining : remaining - minimum;
    if (block <= 0 || (task.splittable !== false && block < minimum)
      || adjustedTaskOccurrence(input, task.id, [at, at + block * MINUTE])) return [];
    if (task.splittable === false && task.id !== plannedTask) {
      const held = ctx.work.filter(w => w.taskId === task.id).map((w): Interval => [w.start, w.end]);
      if (block < remaining || !allocatedRequiredWork(ctx.required.get(task.id) ?? task, [...held, [at, at + block * MINUTE]])) return [];
    }
    return [{ task, at, block, due, priorAt: prior ? prior.start : Infinity }];
  }).sort((a, b) => a.due - b.due || a.priorAt - b.priorAt)[0];
  if (offer) {
    const { task, at, block } = offer;
    const due = dueLabel(task, tz);
    result.push({
      choice: "task", start: iso(at, tz), end: iso(at + block * MINUTE, tz), title: `${task.title}を${block}分`,
      reason: reasons?.get(task.id) ?? (due ? `締切が${due}だから、夜に回さないように` : "夜に回さないように、今のうちに"),
      taskId: task.id, evidence: [], score: taskScore(task, now),
    });
  }

  // 夜を一律除外しない。軽い散歩を候補にし、就寝準備の枠には入れない。
  if (length >= WALK_MINUTES) {
    const evening = minute >= 19 * 60;
    const freshWeather = weatherFreshness(input) === "fresh";
    const weather = freshWeather ? input.weather : undefined;
    const indoors = weather && ((weather.temperatureC ?? 20) >= 35 || (weather.temperatureC ?? 20) <= 0
      || (weather.weatherCode ?? 0) >= 51);
    const tired = debt >= 60;
    const goalMet = input.activity?.status === "fresh" && input.activity.goalStatus === "met";
    const walkMinutes = tired || goalMet ? 10 : WALK_MINUTES;
    if (!cancelledOccurrence(input, "walk", [start, start + walkMinutes * MINUTE])) result.push({
      choice: "walk", start: iso(start, tz), end: iso(start + walkMinutes * MINUTE, tz),
      title: `${indoors ? "室内で軽く歩く" : "軽い散歩"} ${walkMinutes}分`,
      reason: tired ? "睡眠が短かったので、眠気や疲れを確かめて無理のない範囲で"
        : goalMet ? "今日の活動目標は達成済みなので、気分転換したいときの短い散歩として"
        : !freshWeather ? "天気は未確認なので、外の様子を見て屋内か屋外を選ぼう"
        : indoors ? "今の天候や気温に合わせて、屋内でも体を動かせるから"
        : evening ? "夜も強度や疲れを確かめて、就寝準備までに軽く体を動かそう" : "空き時間に軽く体を動かして気分を切り替えるため",
      evidence: tired ? ["craven2022"] : evening ? ["stutz2019"] : [],
      score: goalMet ? 0.5 : 1,
    });
  }
  return result;
}

export function buildSlots(input: RhythmInput, intervals: Interval[], debt: number,
  deadlineWork?: ScheduledWork[], reasons?: Map<string, string>, tasks = input.tasks, pins: ScheduledWork[] = []): FreeSlot[] {
  const ctx: CandidateContext = { input, debt, enhanced: schedulesUndatedWork(input),
    required: new Map(tasks.map(task => [task.id, task])), work: [...pins],
    napOffered: canonicalAdjustments(input).some((a) => a.action === "move" && a.kind === "nap"), taskRemaining: new Map() };
  const now = parse(input.now);
  const segments = intervals.flatMap(([start, end]) => {
    const segments: { start: number; end: number; task?: string | null }[] = [];
    let from = start;
    for (const work of (deadlineWork ?? []).filter(w => w.start >= start && w.end <= end).sort((a, b) => a.start - b.start)) {
      if (work.start > Math.max(from, ceilTo(now, 5))) segments.push({ start: from, end: work.start, task: null });
      const planned = ctx.required.get(work.taskId);
      const minimum = planned?.minBlockMinutes ?? 1;
      let cursor = work.start;
      while (cursor < work.end) {
        const cap = cursor + Math.max(TASK_BLOCK_MAX, minimum) * MINUTE;
        const until = planned?.splittable === false || work.end - cap < minimum * MINUTE ? work.end : cap;
        segments.push({ start: cursor === work.start && cursor === ceilTo(now, 5) ? Math.min(from, cursor) : cursor,
          end: until, task: work.taskId });
        cursor = until;
      }
      from = work.end;
    }
    if (from < end) segments.push({ start: from, end, task: deadlineWork ? null : undefined });
    return segments;
  });
  return segments.map(({ start, end, task }) => {
    // 終わった空き時間には提案しない（作業の残り時間もそこに割り当てない）。
    const availableStart = Math.max(start, ceilTo(now, 5));
    const candidates = end <= availableStart || (!task && end - availableStart < MIN_SLOT_MINUTES * MINUTE)
      ? [] : candidatesFor([availableStart, end], ctx, task, reasons);
    const chosen = pickByRule(candidates);
    if (chosen?.choice === "task" && chosen.taskId) {
      ctx.work.push({ taskId: chosen.taskId, start: parse(chosen.start), end: parse(chosen.end) });
      const used = (parse(chosen.end) - parse(chosen.start)) / MINUTE;
      const task = input.tasks.find((t) => t.id === chosen.taskId)!;
      ctx.taskRemaining.set(chosen.taskId, (ctx.taskRemaining.get(chosen.taskId) ?? remainingMinutes(task)) - used);
    }
    return { id: `slot-${iso(start, input.timeZone).slice(11, 16).replace(":", "")}`, start: iso(start, input.timeZone),
      end: iso(end, input.timeZone), candidates, chosen, chosenBy: chosen ? "rule" : null };
  });
}

export function pickByRule(candidates: SlotCandidate[]): SlotCandidate | null {
  return [...candidates].sort((a, b) => b.score - a.score)[0] ?? null;
}

function withdrawTaskCandidate(slot: FreeSlot): void {
  slot.candidates = slot.candidates.filter(candidate => candidate.choice !== "task");
  if (slot.chosen?.choice !== "task") return;
  slot.chosen = pickByRule(slot.candidates);
  slot.chosenBy = slot.chosen ? "rule" : null;
}

function reconcileIndivisibleWork(input: RhythmInput, slots: FreeSlot[], pins: FreeSlot[]): void {
  for (const task of input.tasks.filter(task => task.splittable === false)) {
    const automatic = slots.filter(slot => slot.chosen?.taskId === task.id);
    if (!automatic.length) continue;
    const held = pins.filter(pin => pin.chosen?.taskId === task.id);
    const blocks = [...held, ...automatic].flatMap(({ chosen }): Interval[] => chosen
      ? [[Math.max(parse(input.now), parse(chosen.start)), parse(chosen.end)]] : []).filter(([start, end]) => start < end);
    if (allocatedRequiredWork(task, blocks)) continue;
    for (const slot of slots.filter(slot => slot.candidates.some(c => c.taskId === task.id))) withdrawTaskCandidate(slot);
  }
}

/** AI に選択を替えられても、残り時間以上の作業を重複予約しない。 */
export function reconcileTaskAllocations(input: RhythmInput, slots: FreeSlot[], original = input, pins: FreeSlot[] = []): Set<string> {
  const remaining = new Map(input.tasks.map((task) => [task.id, remainingMinutes(task)]));
  const required = new Map(original.tasks.map(task => [task.id, task]));
  const work: ScheduledWork[] = [];
  reconcileIndivisibleWork(original, slots, pins);
  const unavailablePins = new Set<string>();
  for (const slot of [...slots, ...pins].sort((a, b) => parse(a.start) - parse(b.start))) {
    const candidate = slot.candidates.find(c => c.taskId);
    const task = original.tasks.find(item => item.id === candidate?.taskId);
    if (!task || !candidate) continue;
    const possible = !task.waitingOnOthers && prerequisitesPlaced(task, parse(candidate.start), work, required);
    if (slot.targetId && !possible) {
      unavailablePins.add(slot.targetId);
      continue;
    }
    const available = slot.targetId ? remainingMinutes(task) : remaining.get(task.id) ?? 0;
    if (!possible || available <= 0) {
      withdrawTaskCandidate(slot);
      continue;
    }
    const chosen = slot.chosen;
    if (chosen?.choice !== "task") continue;
    const proposed = (parse(chosen.end) - parse(chosen.start)) / MINUTE;
    const used = Math.min(available, proposed);
    if (!slot.targetId) {
      const minimum = Math.min(task.minBlockMinutes ?? 1, remainingMinutes(input.tasks.find(item => item.id === task.id) ?? task));
      if (task.splittable === false ? used < proposed : used < minimum) {
        withdrawTaskCandidate(slot);
        continue;
      }
      slot.chosen = { ...chosen, end: iso(parse(chosen.start) + used * MINUTE, input.timeZone), title: `${task.title}を${used}分` };
      remaining.set(task.id, available - used);
    }
    const start = Math.max(parse(original.now), parse(chosen.start));
    const end = parse(chosen.start) + used * MINUTE;
    if (end > start) work.push({ taskId: task.id, start, end });
  }
  return unavailablePins;
}
