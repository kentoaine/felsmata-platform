import { model } from "../capacity/model.js";
import { addDays, planDayStart } from "../time.js";
import type { PlanningDays } from "./bands.js";
import { cutoff } from "./deadlines.js";
import type { StartDelay } from "./stability.js";
import type { DayDecision, EngineInput, EngineTask, Projection, StartBy } from "./types.js";
import { displaced, shortage } from "./verification-projection.js";

const MAX_TASKS = 16;
const MAX_REPLANS_PER_TASK = 7;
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

function startCandidates(input: EngineInput, calendar: PlanningDays, task: EngineTask, remainingMinutes: number,
  firstAgreement = Infinity) {
  const until = cutoff(task);
  const needed = remainingMinutes * model.day.estimateFactor;
  const candidates = [];
  let room = 0;
  for (let i = calendar.future.length - 1; i >= 0; i--) {
    const day = calendar.future[i], date = input.days[i + 1]?.date;
    if (!day || !date) continue;
    const notBefore = Math.max(day.start, task.notBefore ?? -Infinity);
    if (notBefore >= until || !day.free.some(w => w.start < until && w.end > notBefore)) continue;
    room += day.limits.total;
    if (room >= needed && notBefore <= firstAgreement) candidates.push({ date, notBefore });
  }
  return candidates.reverse();
}

export function setStartDays(input: EngineInput, calendar: PlanningDays, plan: Projection, replay: Replay) {
  const { decision } = plan;
  const tasks = new Map(input.tasks.map(t => [t.id, t]));
  const last = input.days.at(-1);
  const through = last ? planDayStart(addDays(last.date, 1), input.timeZone) : 0;
  const fixed = keepsAgreements(input, plan);
  const agreed = [decision, ...plan.futureDecisions].flatMap(day => day.blocks.filter(b => b.agreed));
  let searched = 0;
  const ordered = [...decision.outlooks].sort((a, b) => a.dueAt - b.dueAt);
  decision.startBy = ordered.map(({ taskId, dueAt, remainingMinutes, shortageMinutes, outlook }): StartBy => {
    const task = tasks.get(taskId);
    const unknown = { taskId, state: "unknown", day: null } as const;
    if (task?.started || task?.actions.some(a => a.continued)) return { taskId, state: "started", day: null };
    if (!task || !fixed || input.calendarChecked === false || !(task.horizonComplete ?? input.horizonComplete)
      || dueAt > through || shortageMinutes || (outlook !== "ok" && outlook !== "tight")) return unknown;
    const firstAgreement = agreed.find(b => b.taskId === taskId)?.start;
    const candidates = startCandidates(input, calendar, task, remainingMinutes, firstAgreement);
    if (candidates.length) searched++;
    let low = 0, high = candidates.length - 1;
    let latest: string | undefined;
    for (let remaining = MAX_REPLANS_PER_TASK; low <= high; remaining--) {
      if (searched > MAX_TASKS || !remaining) {
        (decision.incompleteStartByTaskIds ??= []).push(taskId);
        return unknown;
      }
      const searchableEarlierDays = 2 ** (remaining - 1) - 1;
      const index = Math.min(high, low + searchableEarlierDays);
      const candidate = candidates[index];
      if (!candidate) throw new RangeError("着手日の候補がありません");
      const { date, notBefore } = candidate;
      const delayed = input.tasks.map(t => t === task ? { ...t, notBefore } : t);
      const trial = replay({ ...input, tasks: delayed }, calendar, { original: plan, notBefore });
      if (!shortage(trial, taskId) && keepsAgreements(input, trial) && !displaced(input, plan, trial, taskId).length) {
        latest = date;
        low = index + 1;
      } else {
        high = index - 1;
      }
    }
    if (latest) return { taskId, state: "ahead", day: latest };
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
