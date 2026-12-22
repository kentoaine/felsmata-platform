import type { ActionWork } from "../action-work.js";
import type { PlanningDays } from "./bands.js";
import { selectBlock, type Request } from "./choice.js";
import { deadlines, dueSoon, duration, spent } from "./deadlines.js";
import { needOf } from "./piece.js";
import type { DayDecision, EngineInput, EngineTask, Placed } from "./types.js";

/** 締切のない作業は、1日に合わせてこの長さまで。1つ目が分けられないときだけ50分まで許す。 */
const OPTIONAL_MINUTES = 25;

interface Schedule {
  input: EngineInput;
  days: PlanningDays;
  blocks: Placed[];
  conflicts: DayDecision["conflicts"];
  lighterThan?: Placed;
}

function finished(blocks: Placed[], action: ActionWork) {
  return blocks.some(b => b.actionId === action.id && !b.part.more);
}

function remaining(blocks: Placed[], action: ActionWork) {
  return action.minutes - blocks.reduce((sum, b) => sum + (b.actionId === action.id ? duration(b) : 0), 0);
}

function extendRun(schedule: Schedule, action: ActionWork, block: Placed) {
  if (block.agreed || block.starter || block.part.index === 1) return false;
  const { blocks, days, input } = schedule;
  const index = blocks.findIndex(b => b.actionId === action.id && b.end === block.start);
  const prior = blocks[index];
  if (!prior || prior.agreed || prior.starter || prior.start < (input.ease.lighterUntil ?? -Infinity)) return false;
  if (prior.part.index === 1 && action.demand.emotional === 3) return false;
  if (days.today.bands.some(b => b.start < block.end && prior.start < b.end && b.band < block.need)) return false;
  if (prior.reasons.some(r => r.kind === "suits_time" || r.kind === "suits_place")) return false;
  blocks[index] = { ...prior, end: block.end, part: { ...prior.part, more: block.part.more } };
  return true;
}

function place(schedule: Schedule, request: Omit<Request, "harder" | "lighterThan">) {
  const { input, days: { today }, blocks, conflicts, lighterThan } = schedule;
  const { action, task, must } = request;
  if (conflicts.some(c => c.actionId === action.id)) return;
  const need = needOf(action);
  const used = spent(blocks);
  const room = Math.min(today.limit - input.doneMinutesToday - used.total,
    need === 3 ? today.heavyLimit - input.doneHeavyMinutesToday - used.heavy : Infinity);
  const allowance = must && dueSoon(task, input.now) ? Math.max(room, request.budget) : room;
  const budget = Math.min(request.budget, allowance);
  if (budget <= 0) return;
  const harder = need === 1 && input.tasks.some(t => t.actions.some(a => needOf(a) > 1 && !finished(blocks, a)));
  const block = selectBlock(input, today, blocks, { ...request, budget, harder, lighterThan });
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
  for (const action of task.actions) {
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
  const ordered = [...input.agreed].sort((a, b) => a.start - b.start || a.actionId.localeCompare(b.actionId));
  for (const fixed of ordered) {
    const draft = { ...schedule, blocks: [...schedule.blocks] };
    const row = required.find(d => d.task.actions.some(a => a.id === fixed.actionId));
    const prior = spent(draft.blocks.filter(b => b.taskId === row?.task.id)).total;
    if (reserve(draft, fixed, (row?.must ?? 0) - prior)) schedule.blocks = draft.blocks;
    else schedule.conflicts.push({ actionId: fixed.actionId, start: fixed.start });
  }
}

function fill(schedule: Schedule, task: EngineTask, quota: number, must: boolean) {
  const { blocks } = schedule;
  let added = 0;
  for (const action of task.actions) {
    if (finished(blocks, action)) continue;
    while (added < quota && !finished(blocks, action)) {
      const left = remaining(blocks, action);
      const minimum = action.splittable && left >= 20 ? 10 : left;
      let budget = quota - added;
      if (task.dueAt === null && quota === OPTIONAL_MINUTES && added === 0) budget = Math.max(budget, Math.min(minimum, 50));
      if (!must && task.dueAt !== null) {
        if (added === 0) budget = Math.max(budget, minimum);
        if (action.minutes <= 25 && budget >= minimum) budget = left;
      }
      const block = place(schedule, { task, action, must, budget, comfortable: task.dueAt === null });
      if (!block) return added;
      added += duration(block);
    }
    if (added >= quota) break;
  }
  return added;
}

export function placeDay(input: EngineInput, days: PlanningDays, lighterThan?: Placed) {
  const schedule: Schedule = { input, days, lighterThan, blocks: [], conflicts: [] };
  agreements(schedule);
  const fixed = [...schedule.blocks];
  const due = deadlines(input, days, fixed);
  const placed = due.map(d => fill(schedule, d.task, d.must, true));
  for (const [i, d] of due.entries()) fill(schedule, d.task, d.target - (placed[i] ?? 0), false);
  let optional = OPTIONAL_MINUTES;
  for (const task of input.tasks) {
    if (task.dueAt === null && optional > 0) optional -= fill(schedule, task, optional, false);
  }
  return { ...schedule, fixed, due };
}

export type Placement = ReturnType<typeof placeDay>;

function needsBreakdown(plan: Placement, task: EngineTask, action: ActionWork) {
  if (action.splittable || !(task.horizonComplete ?? plan.input.horizonComplete) || (task.dueAt !== null && task.dueAt <= plan.input.now)) return false;
  const { today, hopeful } = plan.days;
  const request = { task, action, budget: action.minutes, must: true, harder: false };
  return ![today, ...hopeful].some(day => selectBlock(plan.input, day, [], request));
}

export function heldActions(plan: Placement) {
  const held: DayDecision["held"] = [];
  for (const task of plan.input.tasks) {
    let waiting = false;
    for (const action of task.actions) {
      if (finished(plan.blocks, action)) continue;
      if (!plan.blocks.some(b => b.actionId === action.id)) {
        const declined = plan.input.declined.some(d => d.actionId === action.id && d.until > plan.input.now);
        const why = waiting ? "waits_previous" : declined ? "declined"
          : needsBreakdown(plan, task, action) ? "needs_breakdown" : "no_room";
        held.push({ taskId: task.id, actionId: action.id, why });
      }
      waiting = true;
    }
  }
  return held;
}
