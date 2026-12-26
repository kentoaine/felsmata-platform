import { MINUTE } from "../time.js";
import { planningDays } from "./bands.js";
import { forwardPlan, project } from "./decide.js";
import { FIRST_EMOTIONAL_MINUTES, SMALLEST_PIECE } from "./piece.js";
import type { DayDecision, DayWindow, EngineInput, Projection } from "./types.js";
import { auditWindow, legacyAllowances, workDeadline } from "./verification-limits.js";
import { auditMilestones, auditOutlooks } from "./verification-projection.js";
import { restCheck } from "./verification-rest.js";

export type Violation =
  | { date: string; kind: "invalid_change" | "displaced" | "outlook"; taskId: string }
  | { date: string; kind: "milestone"; taskId: string; goalId: string }
  | { date: string; kind: "daily_limit" | "cognitive_limit" | "physical_limit"; excessMinutes: number }
  | { date: string; kind: "deadline" | "order" | "wind_down" | "busy" | "overlap" | "break" | "invalid_block"; actionId: string };

export function verifyDecision(input: EngineInput, result: DayDecision | Projection): Violation[] {
  if (input.days[0]?.date !== input.date) throw new RangeError("先頭に今日の計画日が必要です");
  const tasks = new Map(input.tasks.map(task => [task.id, task]));
  const progress = new Map<string, number>();
  const last = new Map<string, string>();
  const windows = input.days.map(day => auditWindow(day, input.timeZone));
  const violations: Violation[] = [];
  let previousEnd = -Infinity;

  function checkDay(day: DayWindow, decision: DayDecision, index: number) {
    const { date } = day;
    const today = date === input.date;
    const window = windows[index];
    if (!window) throw new RangeError("見通しの範囲外です");
    const { start, end, calendar, limits } = window;
    const now = today ? input.now : start;
    const legacy = day.capacity.source === "legacy";
    const emergency = legacy ? legacyAllowances(input, index, now, progress, decision.blocks) : undefined;
    const agreements = today ? input.agreed : day.agreed ?? [];
    const times = today ? input.times : day.times;
    const used = { total: 0, cognitive: 0, physical: 0 };
    const checkRest = restCheck(input, day);

    for (const block of decision.blocks) {
      const { actionId } = block;
      const task = tasks.get(block.taskId);
      const action = task?.actions.find(a => a.id === actionId);
      const minutes = (block.end - block.start) / MINUTE;
      if (!task || !action || !Number.isFinite(minutes) || minutes <= 0) {
        violations.push({ date, kind: "invalid_block", actionId });
        continue;
      }
      const { cognitive, physical } = action.demand;
      const need = cognitive > physical ? cognitive : physical;
      if (block.start < previousEnd) violations.push({ date, kind: "overlap", actionId });
      const rest = checkRest(block, action, need, task.dueAt, now);
      if (rest.missing) violations.push({ date, kind: "break", actionId });
      previousEnd = Math.max(previousEnd, block.end);
      if (block.end > workDeadline(task)) violations.push({ date, kind: "deadline", actionId });
      if (block.end > end) violations.push({ date, kind: "wind_down", actionId });
      const agreed = agreements.some(a => a.actionId === actionId && a.start === block.start
        && (a.startOnly ? minutes <= a.minutes : minutes === a.minutes));
      const started = block.agreed && agreed && block.end > now;
      const elsewhere = action.place && input.places?.some(p => p.kind !== action.place && p.start < block.end && block.start < p.end);
      if ((block.start < now && !started) || elsewhere || block.start < Math.max(start, day.dayStart)
        || !calendar.some(([s, e]) => s <= block.start && block.end <= e)) {
        violations.push({ date, kind: "busy", actionId });
      }
      const after = action.after ?? task.actions.slice(0, task.actions.indexOf(action)).map(a => a.id);
      const waiting = after.some(id => {
        const prior = task.actions.find(a => a.id === id);
        return !prior || (progress.get(id) ?? 0) < prior.minutes;
      });
      if (waiting || block.start < (task.notBefore ?? -Infinity)
        || input.declined.some(d => d.actionId === actionId && block.start < d.until)) {
        violations.push({ date, kind: "order", actionId });
      }
      const previous = progress.get(actionId) ?? 0;
      const done = previous + minutes;
      const smallPart = minutes !== action.minutes
        && (minutes < SMALLEST_PIECE || (done < action.minutes && action.minutes - done < SMALLEST_PIECE));
      const longStart = previous === 0 && !action.continued && action.demand.emotional === 3 && action.splittable
        && action.minutes >= 2 * SMALLEST_PIECE && minutes > FIRST_EMOTIONAL_MINUTES;
      const falseAvoidance = block.reasons.some(r => r.kind === "over_avoid")
        && !times?.[need]?.avoid.some(w => w.start < block.end && block.start < w.end);
      if (rest.invalid || smallPart || longStart || done > action.minutes || (!action.splittable && minutes !== action.minutes)
        || (block.agreed && !agreed) || falseAvoidance) {
        violations.push({ date, kind: "invalid_block", actionId });
      }
      progress.set(actionId, done);
      last.set(actionId, date);
      const allowance = emergency?.get(task.id) ?? 0;
      const counted = Math.max(0, minutes - allowance);
      emergency?.set(task.id, Math.max(0, allowance - minutes));
      used.total += counted;
      if (cognitive === 3 || (legacy && physical === 3)) used.cognitive += counted;
      if (physical === 3 || (legacy && cognitive === 3)) used.physical += counted;
    }
    const daily = used.total - Math.max(0, limits.total - (today ? input.doneMinutesToday : 0));
    if (daily > 0) violations.push({ date, kind: "daily_limit", excessMinutes: daily });
    for (const axis of ["cognitive", "physical"] as const) {
      const completed = today ? input.doneHeavyMinutesToday[axis] : 0;
      const excessMinutes = used[axis] - Math.max(0, limits[axis] - completed);
      if (excessMinutes > 0) violations.push({ date, kind: `${axis}_limit`, excessMinutes });
    }
  }

  const projection = "decision" in result ? result : input.days.length === 1 ? { decision: result, futureDecisions: [] }
    : project(input, forwardPlan(input, planningDays(input)).days, result);
  const days = [projection.decision, ...projection.futureDecisions];
  if (days.length > input.days.length) throw new RangeError("見通しの範囲外です");
  for (const [i, day] of input.days.entries()) {
    const decision = days[i];
    if (decision) checkDay(day, decision, i);
    for (const { actionId, start } of i === 0 ? input.agreed : day.agreed ?? []) {
      const placed = decision?.blocks.some(b => b.agreed && b.actionId === actionId && b.start === start);
      const conflict = decision?.conflicts.some(c => c.actionId === actionId && c.start === start);
      if (!placed && !conflict) violations.push({ date: day.date, kind: "invalid_block", actionId });
    }
  }
  violations.push(...auditOutlooks(input, windows, projection.decision, progress));
  const short = new Set(projection.decision.outlooks.filter(o => o.shortageMinutes > 0).map(o => o.taskId));
  violations.push(...auditMilestones(input, windows, projection.decision.milestones, short, progress, last));
  return violations;
}
