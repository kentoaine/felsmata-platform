import { model } from "../capacity/model.js";
import { mergeIntervals } from "../day.js";
import { addDays, MINUTE, planDayStart } from "../time.js";
import { planningDays } from "./bands.js";
import { addWork, duration, emptyMinutes, limitsFor } from "./budget.js";
import { cutoff, dueSoon } from "./deadlines.js";
import { forwardPlan, project } from "./decide.js";
import { prerequisites } from "./dependencies.js";
import { milestonesFor } from "./milestones.js";
import type { DayDecision, DayWindow, EngineInput, Projection } from "./types.js";

export type Violation =
  | { date: string; kind: "invalid_change" | "displaced"; taskId: string }
  | { date: string; kind: "milestone"; taskId: string; goalId: string }
  | { date: string; kind: "daily_limit" | "cognitive_limit" | "physical_limit"; excessMinutes: number }
  | { date: string; kind: "deadline" | "order" | "wind_down" | "busy" | "overlap" | "invalid_block"; actionId: string };

export function verifyDecision(input: EngineInput, result: DayDecision | Projection): Violation[] {
  if (input.days[0]?.date !== input.date) throw new RangeError("先頭に今日の計画日が必要です");
  const tasks = new Map(input.tasks.map(task => [task.id, task]));
  const progress = new Map<string, number>();
  const violations: Violation[] = [];
  let previousEnd = -Infinity;

  function checkDay(day: DayWindow, decision: DayDecision) {
    const { date } = day;
    const today = date === input.date;
    const start = planDayStart(date, input.timeZone);
    const now = today ? input.now : start;
    const end = Math.min(day.windDown - model.day.windDownBuffer * MINUTE, planDayStart(addDays(date, 1), input.timeZone));
    const free = mergeIntervals(day.free.map(w => [w.start, w.end]));
    const legacy = day.capacity.source === "legacy";
    const limits = limitsFor(day);
    const used = emptyMinutes();

    for (const block of decision.blocks) {
      const { actionId } = block;
      const task = tasks.get(block.taskId);
      const action = task?.actions.find(a => a.id === actionId);
      const minutes = duration(block);
      if (!task || !action || !Number.isFinite(minutes) || minutes <= 0) {
        violations.push({ date, kind: "invalid_block", actionId });
        continue;
      }
      if (block.start < previousEnd) violations.push({ date, kind: "overlap", actionId });
      previousEnd = Math.max(previousEnd, block.end);
      if (block.end > cutoff(task)) violations.push({ date, kind: "deadline", actionId });
      if (block.end > end) violations.push({ date, kind: "wind_down", actionId });
      const started = block.agreed && block.end > now
        && input.agreed.some(a => a.actionId === actionId && a.start === block.start);
      const elsewhere = action.place && input.places?.some(p => p.kind !== action.place && p.start < block.end && block.start < p.end);
      if ((block.start < now && !started) || elsewhere || block.start < Math.max(start, day.dayStart)
        || !free.some(([s, e]) => s <= block.start && block.end <= e)) {
        violations.push({ date, kind: "busy", actionId });
      }
      const waiting = prerequisites(task.actions, task.actions.indexOf(action)).some(id => {
        const prior = task.actions.find(a => a.id === id);
        return !prior || (progress.get(id) ?? 0) < prior.minutes;
      });
      if (waiting || block.start < (task.notBefore ?? -Infinity)
        || input.declined.some(d => d.actionId === actionId && block.start < d.until)) {
        violations.push({ date, kind: "order", actionId });
      }
      const done = (progress.get(actionId) ?? 0) + minutes;
      if (done > action.minutes || (!action.splittable && minutes !== action.minutes)) {
        violations.push({ date, kind: "invalid_block", actionId });
      }
      progress.set(actionId, done);
      const urgent = legacy && dueSoon(task, now)
        && block.reasons.some(r => r.kind === "must_today" || r.kind === "over_avoid");
      if (!urgent) addWork(used, action, minutes, legacy);
    }
    const daily = used.total - Math.max(0, limits.total - (today ? input.doneMinutesToday : 0));
    if (daily > 0) violations.push({ date, kind: "daily_limit", excessMinutes: daily });
    for (const axis of ["cognitive", "physical"] as const) {
      const completed = today ? input.doneHeavyMinutesToday[axis] : 0;
      const excessMinutes = used[axis] - Math.max(0, limits[axis] - completed);
      if (excessMinutes > 0) violations.push({ date, kind: `${axis}_limit`, excessMinutes });
    }
  }

  const projection = "decision" in result ? result : project(input, forwardPlan(input, planningDays(input)).days, result);
  const days = [projection.decision, ...projection.futureDecisions];
  for (const [i, decision] of days.entries()) {
    const day = input.days[i];
    if (!day) throw new RangeError("見通しの範囲外です");
    checkDay(day, decision);
  }
  const today = projection.decision;
  if (today.milestones.length || input.tasks.some(t => t.actions.some(a => a.goalId))) {
    const expected = milestonesFor(input, planningDays(input), projection);
    const missing = new Map(expected.map(m => [m.taskId + "/" + m.goalId, m]));
    for (const { taskId, goalId, plannedDay, latestDay, slackDays } of today.milestones) {
      const key = taskId + "/" + goalId;
      const row = missing.get(key);
      if (!row || row.plannedDay !== plannedDay || row.latestDay !== latestDay || row.slackDays !== slackDays || slackDays < 0) {
        violations.push({ date: input.date, kind: "milestone", taskId, goalId });
      }
      missing.delete(key);
    }
    for (const { taskId, goalId } of missing.values()) violations.push({ date: input.date, kind: "milestone", taskId, goalId });
  }
  return violations;
}
