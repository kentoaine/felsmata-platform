import { addDays, planDayStart } from "../time.js";
import type { PlanningDays } from "./bands.js";
import { cutoff } from "./deadlines.js";
import type { StartDelay } from "./stability.js";
import type { DayDecision, EngineInput, Projection, StartBy } from "./types.js";
import { displaced, shortage } from "./verification-projection.js";

const MAX_REPLANS = 42;
const MAX_ACTIONS_REPLAYED = 120;
type Replay = (input: EngineInput, days: PlanningDays, delay: StartDelay) => Projection;

function keepsAgreements(input: EngineInput, plan: Projection) {
  const days = [plan.decision, ...plan.futureDecisions];
  return input.days.every((day, i) => (i ? day.agreed ?? [] : input.agreed).every(fixed =>
    days[i]?.blocks.some(b => b.agreed && b.actionId === fixed.actionId && b.start === fixed.start)));
}

function markToday(decision: DayDecision, taskId: string) {
  const first = decision.blocks.find(b => b.taskId === taskId);
  if (!first) return false;
  const other = first.reasons.find(r => r.kind === "suits_time" || r.kind === "suits_place") ?? first.reasons[0];
  first.reasons = other ? [{ kind: "start_today" }, other] : [{ kind: "start_today" }];
  return true;
}

export function setStartDays(input: EngineInput, calendar: PlanningDays, plan: Projection, replay: Replay) {
  const { decision } = plan;
  const tasks = new Map(input.tasks.map(t => [t.id, t]));
  const last = input.days.at(-1);
  const through = last ? planDayStart(addDays(last.date, 1), input.timeZone) : 0;
  const fixed = keepsAgreements(input, plan);
  const actions = input.tasks.reduce((count, task) => count + task.actions.length, 0);
  let remaining = Math.min(MAX_REPLANS, Math.max(1, Math.floor(MAX_ACTIONS_REPLAYED / actions)));
  const ordered = [...decision.outlooks].sort((a, b) => a.dueAt - b.dueAt);
  decision.startBy = ordered.map(({ taskId, dueAt, shortageMinutes, outlook }): StartBy => {
    const task = tasks.get(taskId);
    const unknown = { taskId, state: "unknown", day: null } as const;
    if (task?.started || task?.actions.some(a => a.continued)) return { taskId, state: "started", day: null };
    if (!task || !fixed || input.calendarChecked === false || !(task.horizonComplete ?? input.horizonComplete)
      || dueAt > through || shortageMinutes || (outlook !== "ok" && outlook !== "tight")) return unknown;
    const until = cutoff(task);
    const agreed = decision.blocks.find(b => b.agreed && b.taskId === taskId);
    for (let i = calendar.future.length - 1; !agreed && i >= 0; i--) {
      const day = calendar.future[i], date = input.days[i + 1]?.date;
      if (!day || !date || day.start >= until || !day.free.some(w => w.start < until && w.end > (task.notBefore ?? 0))) continue;
      if (!remaining) {
        (decision.incompleteStartByTaskIds ??= []).push(taskId);
        return unknown;
      }
      remaining--;
      const notBefore = Math.max(day.start, task.notBefore ?? -Infinity);
      const delayed = input.tasks.map(t => t === task ? { ...t, notBefore } : t);
      const trial = replay({ ...input, tasks: delayed }, calendar, { original: plan, notBefore });
      if (!shortage(trial, taskId) && keepsAgreements(input, trial) && !displaced(input, plan, trial, taskId).length) {
        return { taskId, state: "ahead", day: date };
      }
    }
    return markToday(decision, taskId) ? { taskId, state: "today", day: input.date } : unknown;
  });
  const starts = new Map(decision.startBy.map(s => [s.taskId, s]));
  for (const [index, later] of plan.futureDecisions.entries()) {
    const date = input.days[index + 1]?.date;
    if (!date) continue;
    later.startBy = later.outlooks.map(({ taskId }): StartBy => {
      const start = starts.get(taskId);
      if (start?.day === date && markToday(later, taskId)) return { taskId, state: "today", day: date };
      if (start?.day && start.day > date) return start;
      return { taskId, state: start?.state === "started" ? "started" : "unknown", day: null };
    });
  }
}
