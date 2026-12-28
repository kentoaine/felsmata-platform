import type { ActionWork } from "../action-work.js";
import { MINUTE } from "../time.js";
import { workFrom, type PlanningDays, type Workday } from "./bands.js";
import { addWork, duration, emptyMinutes, remainingBudget, roomForAction, spent, type Minutes } from "./budget.js";
import { latestWorkStart, selectBlock, type Request } from "./choice.js";
import { cutoff, deadlines, dueSoon, scarceLoads, type Deadline } from "./deadlines.js";
import { ancestors, orderedTask } from "./dependencies.js";
import { comparePlanIds } from "./order.js";
import { BREAK } from "./pacing.js";
import { firstPieceMinutes, minimumPiece, needOf, RUN_MINUTES, SHORT_ACTION, SMALLEST_PIECE } from "./piece.js";
import { preferStable, type Ranking } from "./stability.js";
import type { DayDecision, EngineInput, EngineTask, PendingAction, Placed, TentativeStart } from "./types.js";

/** 締切のない作業は、1日に合わせてこの長さまで。1つ目が分けられないときだけ50分まで許す。 */
const OPTIONAL_MINUTES = 25;

interface Schedule {
  input: EngineInput;
  days: PlanningDays;
  blocks: Placed[];
  conflicts: DayDecision["conflicts"];
  lighterThan?: Placed;
  ranking?: Ranking;
}

function finished(blocks: Placed[], action: ActionWork) {
  return blocks.some(b => b.actionId === action.id && !b.part.more);
}

function waitingFor(blocks: Placed[], action: ActionWork) {
  return action.after?.some(id => !blocks.some(b => b.taskId === action.taskId && b.actionId === id && !b.part.more));
}

function remaining(blocks: Placed[], action: ActionWork) {
  return action.minutes - blocks.reduce((sum, b) => sum + (b.actionId === action.id ? duration(b) : 0), 0);
}

function hasWindow(input: EngineInput, task: EngineTask, action: ActionWork, days: Workday[]) {
  if (days[0] && days[0].start >= cutoff(task)) return false;
  const request = { task, action, budget: action.minutes, must: true, harder: false, firstFit: true };
  const minimum = minimumPiece(action);
  return days.some(day => (day.capacity.source === "legacy" || roomForAction(day.limits, action) >= minimum)
    && day.free.some(w => duration(w) >= minimum) && selectBlock(input, day, [], request));
}

function prefixBeforeTomorrow(schedule: Schedule, task: EngineTask, action: ActionWork, prefix: number) {
  const { days, input, blocks } = schedule;
  const tomorrow = days.future[0];
  if (!tomorrow || action.splittable || action.minutes <= RUN_MINUTES || days.today.capacity.source === "legacy"
    || prefix <= 0 || roomForAction(tomorrow.limits, action) < action.minutes) return 0;
  if (hasWindow(input, task, action, days.future.slice(1))) return 0;
  const last = selectBlock({ ...input, now: tomorrow.start, ease: {} }, tomorrow, [], {
    task, action, budget: action.minutes, must: true, harder: false, latestFit: true,
  });
  if (!last) return 0;
  const free = tomorrow.free.reduce((sum, w) => sum + Math.max(0, Math.min(w.end, last.start - BREAK) - w.start), 0);
  const room = Math.floor(Math.min(free / MINUTE, tomorrow.limits.total - action.minutes));
  if (!action.after) return Math.max(0, prefix - room);
  const prior = ancestors(task, action.after);
  const work = task.actions.reduce((sum, a) => sum + (prior.has(a.id) ? remaining(blocks, a) : 0), 0);
  return Math.max(0, work - room);
}

function lastWindowMinutes(schedule: Schedule, task: EngineTask) {
  const { input, days, blocks } = schedule;
  let prefix = 0, required = 0;
  const last: string[] = [];
  for (const action of task.actions) {
    const left = remaining(blocks, action);
    if (left <= 0) continue;
    prefix += left;
    const pending = left === action.minutes ? action : { ...action, minutes: left, continued: true };
    if (!hasWindow(input, task, pending, days.hopeful) && hasWindow(input, task, pending, [days.today])) {
      if (action.after) last.push(action.id);
      else required = prefix;
    } else required = Math.max(required, prefixBeforeTomorrow(schedule, task, pending, prefix - left));
  }
  if (last.length) {
    const needed = ancestors(task, last);
    return Math.max(required, task.actions.reduce((sum, a) => sum + (needed.has(a.id) ? remaining(blocks, a) : 0), 0));
  }
  return required;
}

function extendRun(schedule: Schedule, action: PendingAction, block: Placed) {
  if (block.agreed || block.starter || block.part.index === 1) return false;
  const { blocks, days, input } = schedule;
  const index = blocks.findIndex(b => b.actionId === action.id && b.end === block.start);
  const prior = blocks[index];
  if (!prior || prior.agreed || prior.starter || prior.start < (input.ease.lighterUntil ?? -Infinity)) return false;
  if (!action.continued && prior.part.index === 1 && action.demand.emotional === 3) return false;
  if (days.today.bands.some(b => b.start < block.end && prior.start < b.end && b.band < block.need)) return false;
  if (prior.reasons.some(r => r.kind === "suits_time" || r.kind === "suits_place")) return false;
  blocks[index] = { ...prior, end: block.end, part: { ...prior.part, more: block.part.more } };
  return true;
}

function roomFor({ input, days: { today }, blocks }: Schedule, action: ActionWork, later?: Minutes) {
  return roomForAction(remainingBudget(input, today.limits, blocks, later), action);
}

function place(schedule: Schedule, request: Omit<Request, "harder" | "lighterThan">) {
  const { input, days: { today }, blocks, conflicts, lighterThan } = schedule;
  const { action, task, must } = request;
  if (waitingFor(blocks, action) || conflicts.some(c => c.actionId === action.id)) return;
  const need = needOf(action);
  const room = roomFor(schedule, action);
  const urgent = today.capacity.source === "legacy" && must && dueSoon(task, input.now);
  const budget = urgent ? request.budget : Math.min(request.budget, room);
  if (budget <= 0) return;
  const harder = need === 1 && input.tasks.some(t => t.actions.some(a => needOf(a) > 1 && !finished(blocks, a)));
  const block = selectBlock(input, today, blocks, { ...request, budget, harder, lighterThan }, schedule.ranking);
  if (!block) return;
  if (!extendRun(schedule, action, block)) {
    blocks.push(block);
    blocks.sort((a, b) => a.start - b.start);
  }
  return block;
}

function reserve(schedule: Schedule, fixed: EngineInput["agreed"][number], must: number) {
  const { input, blocks } = schedule;
  const task = input.tasks.find(t => t.actions.some(a => a.id === fixed.actionId));
  if (!task) return;
  const needed = task.actions[0]?.after ? ancestors(task, [fixed.actionId]) : undefined;
  for (const action of task.actions) {
    if (needed && !needed.has(action.id)) continue;
    if (action.id === fixed.actionId) {
      return place(schedule, { task, action, must: must >= fixed.minutes, budget: fixed.minutes, fixed });
    }
    while (!finished(blocks, action)) {
      if (input.agreed.some(a => a.actionId === action.id && a.start >= fixed.start)) return;
      const budget = remaining(blocks, action);
      const block = place(schedule, { task, action, budget, must: must >= budget, until: fixed.start });
      if (!block) return;
      must -= duration(block);
    }
  }
}

function agreements(schedule: Schedule) {
  const { input, days } = schedule;
  if (!input.agreed.length) return;
  const required = deadlines(input, days, []);
  const ordered = [...input.agreed].sort((a, b) => a.start - b.start || comparePlanIds(a.actionId, b.actionId));
  for (const fixed of ordered) {
    const draft = { ...schedule, blocks: [...schedule.blocks] };
    const row = required.find(d => d.task.actions.some(a => a.id === fixed.actionId));
    const prior = spent(draft.blocks.filter(b => b.taskId === row?.task.id));
    if (reserve(draft, fixed, (row?.must ?? 0) - prior)) schedule.blocks = draft.blocks;
    else schedule.conflicts.push({ actionId: fixed.actionId, start: fixed.start });
  }
}

type FillMode = { must: true; later: Minutes } | { must: false; reduced?: boolean };

function remainingTime({ input, days: { today } }: Schedule, blocks: Placed[]) {
  return today.capacity.source === "legacy" ? Infinity : today.limits.total - input.doneMinutesToday - spent(blocks);
}

function fill(schedule: Schedule, task: EngineTask, quota: number, mode: FillMode) {
  const { blocks } = schedule;
  if (quota <= 0 || remainingTime(schedule, blocks) <= 0) return 0;
  const { must } = mode;
  let added = 0;
  for (const action of task.actions) {
    if (finished(blocks, action)) continue;
    while (added < quota && !finished(blocks, action)) {
      const left = remaining(blocks, action);
      const minimum = minimumPiece(action, left);
      let budget = quota - added;
      if (task.dueAt === null && quota === OPTIONAL_MINUTES && added === 0) budget = Math.max(budget, Math.min(minimum, RUN_MINUTES));
      if (task.dueAt !== null && !must && added === 0) budget = Math.max(budget, minimum);
      if (task.dueAt !== null && action.minutes <= SHORT_ACTION && budget >= minimum && budget < left
        && (!must || roomFor(schedule, action, mode.later) >= left)) budget = left;
      const comfortable = task.dueAt === null || (!must && mode.reduced && (schedule.days.today.short || left > SHORT_ACTION));
      const block = place(schedule, { task, action, must, budget, comfortable });
      if (!block) {
        if (action.after) break;
        return added;
      }
      added += duration(block);
    }
    if (added >= quota) break;
  }
  return added;
}

function allocation({ task, must }: Deadline, { input, days, blocks, conflicts, lighterThan }: Schedule) {
  const reserved = emptyMinutes();
  let shortest = Infinity, longest = 0, earliest = input.now;
  if (must > 0 && cutoff(task) > input.now) {
    for (const action of task.actions) {
      const left = remaining(blocks, action);
      if (left <= 0) continue;
      const minimum = minimumPiece(action, left);
      const minutes = Math.min(left, must - reserved.total);
      if (minutes < minimum || conflicts.some(c => c.actionId === action.id)) break;
      const slot = selectBlock(input, days.today, blocks, {
        task, action, budget: minutes, must: true, harder: false, firstFit: true, lighterThan,
      });
      if (!slot) break;
      if (reserved.total === 0) earliest = slot.start;
      addWork(reserved, action, minutes, days.today.capacity.source === "legacy");
      shortest = Math.min(shortest, minimum);
      longest = Math.max(longest, minimum);
      if (reserved.total >= must) break;
    }
  }
  return { task, must, ...reserved, shortest, longest, earliest, added: 0 };
}

type Allocation = ReturnType<typeof allocation>;

function withLater(rows: Allocation[], after: Minutes = emptyMinutes()) {
  const later = { ...after };
  return [...rows].reverse().map(row => {
    const reserved = { row, later: { ...later } };
    later.total += row.total;
    later.cognitive += row.cognitive;
    later.physical += row.physical;
    return reserved;
  }).reverse();
}

function rebalance(schedule: Schedule, fixed: Placed[], earlier: Allocation[], current: Allocation, after: Minutes) {
  const requiredGap = (row: Allocation) => row === current ? row.longest : row.shortest;
  const priority = (a: Allocation, b: Allocation) => requiredGap(b) - requiredGap(a) || b.earliest - a.earliest;
  if (!earlier.some(row => priority(current, row) < 0)) return;
  let keep = 0, longest = Math.max(RUN_MINUTES, current.longest);
  let separateRuns = Number(current.shortest > RUN_MINUTES / 2);
  for (const row of earlier) {
    keep += Math.min(row.must, row.added);
    longest = Math.max(longest, row.longest);
    if (row.shortest > RUN_MINUTES / 2) separateRuns++;
  }
  if (keep + current.added >= remainingTime(schedule, fixed)) return;
  const minutes = keep + Math.max(current.shortest, current.added + 1);
  const from = workFrom(schedule.input), until = cutoff(current.task);
  if (minutes * MINUTE + Math.max(0, separateRuns - 1) * BREAK > until - from) return;
  if (latestWorkStart(schedule.days.today.free, until, minutes, longest) < from) return;
  const order = [...earlier, current].sort(priority);
  const draft = { ...schedule, blocks: [...fixed] };
  const changes = [];
  for (const { row, later } of withLater(order, after)) {
    const added = fill(draft, row.task, row.must, { must: true, later });
    if (row === current ? added <= row.added : added < Math.min(row.added, row.must)) return;
    changes.push({ row, added });
  }
  for (const change of changes) change.row.added = change.added;
  schedule.blocks = draft.blocks;
}

function placeRequired(schedule: Schedule, fixed: Placed[], due: Deadline[]) {
  const earlier: Allocation[] = [];
  const rows = due.map(d => allocation(d, schedule));
  for (const { row, later } of withLater(rows)) {
    row.added = fill(schedule, row.task, row.must, { must: true, later });
    if (earlier.length && row.added < row.total) rebalance(schedule, fixed, earlier, row, later);
    if (row.added) earlier.push(row);
  }
  return rows;
}

function prioritizeBranches(source: EngineInput, days: PlanningDays, task: EngineTask) {
  if (!task.actions.some(a => a.after)) return task;
  const scarce = scarceLoads(task, days);
  const available = remainingBudget(source, days.today.limits, []);
  return orderedTask(task, action => {
    if (roomForAction(available, action) < minimumPiece(action) || !hasWindow(source, task, action, [days.today])) return 3;
    if (!hasWindow(source, task, action, days.hopeful)) return 0;
    if ((scarce.cognitive && action.demand.cognitive === 3) || (scarce.physical && action.demand.physical === 3)) return 1;
    return 2;
  });
}

export function placeDay(source: EngineInput, days: PlanningDays, lighterThan?: Placed, previous?: TentativeStart[]) {
  const tasks = source.tasks.map(task => prioritizeBranches(source, days, task));
  const input = { ...source, tasks };
  const schedule: Schedule = { input, days, lighterThan, blocks: [], conflicts: [] };
  agreements(schedule);
  const fixed = [...schedule.blocks];
  const due = deadlines(input, days, fixed, task => lastWindowMinutes(schedule, task));
  if (previous?.length) schedule.ranking = { choices: new WeakMap() };
  fillDay(schedule, fixed, due);
  if (previous && schedule.ranking) {
    schedule.blocks = preferStable(previous, schedule.blocks, schedule.ranking, ranking => {
      const draft = { ...schedule, blocks: [...fixed], ranking };
      fillDay(draft, fixed, due);
      return draft.blocks;
    });
  }
  return { ...schedule, fixed, due };
}

function fillDay(schedule: Schedule, fixed: Placed[], due: Deadline[]) {
  const { input, days } = schedule;
  const undated = input.undatedToday?.minutes ?? 0;
  const shares = { near: 0, flexible: -Math.max(0, input.doneMinutesToday - undated) };
  const placed = placeRequired(schedule, fixed, due);
  const target = input.targetToday;
  if (target && !target.step) {
    const row = placed.find(d => d.task.id === target.taskId);
    const booked = spent(schedule.blocks.filter(b => b.taskId === target.taskId));
    if (row && target.minutes > booked) row.added += fill(schedule, row.task, target.minutes - booked, { must: false });
  }
  for (const [i, d] of due.entries()) {
    const row = placed[i];
    if (row && d.advance > d.must && d.advance > row.added) {
      row.added += fill(schedule, d.task, d.advance - row.added, { must: false });
    }
    shares[d.pace] += d.share - (row?.added ?? 0);
  }
  for (const [i, d] of due.entries()) {
    const done = placed[i]?.added ?? 0;
    let quota = d.target - done;
    if (quota <= 0) continue;
    if (d.pace === "flexible" && quota < SMALLEST_PIECE) {
      const first = d.task.actions.find(a => !finished(schedule.blocks, a));
      if (first) quota = firstPieceMinutes(first);
    }
    quota = Math.max(d.must - done, Math.min(Math.ceil(shares[d.pace]), quota));
    if (quota <= 0) continue;
    const reduced = d.pace === "flexible" && d.must <= done && days.today.paceFactor < 1;
    shares[d.pace] -= fill(schedule, d.task, quota, { must: false, reduced });
  }
  const optionalIDs = new Set(input.tasks.filter(t => t.dueAt === null).map(t => t.id));
  const booked = spent(fixed.filter(b => optionalIDs.has(b.taskId)));
  let optional = input.undatedToday?.completedWithoutTimer ? 0 : OPTIONAL_MINUTES - undated - booked;
  for (const task of input.tasks) {
    if (optional <= 0) break;
    if (task.dueAt === null) optional -= fill(schedule, task, optional, { must: false });
  }
  if (target?.step) {
    const { step } = target;
    const task = input.tasks.find(t => t.id === target.taskId);
    const action = task?.actions.find(a => a.id === step.actionId);
    const budget = target.minutes - spent(schedule.blocks.filter(b => b.taskId === target.taskId));
    if (task && action && budget > 0) {
      const free = days.today.free.map(w => ({ start: Math.max(w.start, step.start), end: Math.min(w.end, step.end) }))
        .filter(w => w.start < w.end);
      const today = { ...days.today, free };
      place({ ...schedule, days: { ...days, today } }, { task, action, budget, must: false });
    }
  }
}

export type Placement = ReturnType<typeof placeDay>;

function needsBreakdown(plan: Placement, task: EngineTask, action: ActionWork) {
  if (action.splittable || !(task.horizonComplete ?? plan.input.horizonComplete) || (task.dueAt !== null && task.dueAt <= plan.input.now)) return false;
  const { today, hopeful } = plan.days;
  return !hasWindow(plan.input, task, action, [today, ...hopeful]);
}

export function heldActions(plan: Placement) {
  const held: DayDecision["held"] = [];
  for (const task of plan.input.tasks) {
    let waiting = false;
    for (const action of task.actions) {
      if (finished(plan.blocks, action)) continue;
      if (!plan.blocks.some(b => b.actionId === action.id)) {
        const declined = plan.input.declined.some(d => d.actionId === action.id && d.until > plan.input.now);
        const why = (waitingFor(plan.blocks, action) ?? waiting) ? "waits_previous" : declined ? "declined"
          : needsBreakdown(plan, task, action) ? "needs_breakdown" : "no_room";
        held.push({ taskId: task.id, actionId: action.id, why });
      }
      waiting = true;
    }
  }
  return held;
}
