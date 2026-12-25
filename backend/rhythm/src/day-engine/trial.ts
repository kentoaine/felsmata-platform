import { duration, spent } from "./budget.js";
import { revisions, type Revision } from "./changes.js";
import { forwardPlan, projectWork } from "./decide.js";
import { milestonesFor } from "./milestones.js";
import type { EngineInput, PlanChange, Projection } from "./types.js";
import { verifyDecision, type Violation } from "./verify.js";

export interface Trial extends Projection, Revision {
  violations: Violation[];
  shortageAfter: number;
  resolves: boolean;
}

export function shortage(projection: Projection, taskId: string) {
  const row = projection.decision.outlooks.find(o => o.taskId === taskId);
  if (!row) return 0;
  let left = row.remainingMinutes;
  for (const day of [projection.decision, ...projection.futureDecisions]) {
    for (const block of day.blocks) if (block.taskId === taskId) left -= duration(block);
  }
  return Math.max(left, row.shortageMinutes);
}

function applicable(change: PlanChange, before: Projection, revised: Projection, actionId?: string) {
  const { decision, futureDecisions } = revised;
  if (change.kind === "earlier" || change.kind === "place") {
    const today = (p: Projection) => p.decision.outlooks.find(o => o.taskId === change.taskId)?.todayMinutes ?? 0;
    return today(revised) - today(before) === change.minutesToday;
  }
  if (change.kind === "move" || change.kind === "split") {
    const placed = [decision, ...futureDecisions].filter(d => d.blocks.some(b => b.actionId === actionId));
    if (change.kind === "split") return placed.length > 1;
    const booked = (p: Projection) => spent([p.decision, ...p.futureDecisions]
      .flatMap(d => d.blocks.filter(b => b.actionId === actionId)));
    return placed.length > 0 && placed[0] !== decision && booked(revised) >= booked(before);
  }
  return true;
}

function displaced(input: EngineInput, before: Projection, result: Projection, taskId: string) {
  const violations: Violation[] = [];
  const conflicts = [result.decision, ...result.futureDecisions].flatMap(d => d.conflicts);
  for (const day of [before.decision, ...before.futureDecisions]) {
    for (const block of day.blocks) {
      if (block.agreed && conflicts.some(c => c.actionId === block.actionId && c.start === block.start)) {
        violations.push({ date: input.date, kind: "displaced", taskId: block.taskId });
      }
    }
  }
  for (const row of before.decision.outlooks) {
    if (row.taskId === taskId || row.outlook === "unknown") continue;
    if (shortage(result, row.taskId) > shortage(before, row.taskId)) {
      violations.push({ date: input.date, kind: "displaced", taskId: row.taskId });
    }
  }
  return violations;
}

interface Search {
  take: () => boolean;
  improveOn: number;
}

export function evaluateChange(input: EngineInput, before: ReturnType<typeof projectWork>, change: PlanChange, search?: Search) {
  const { taskId } = change;
  let best: Trial | undefined;
  for (const revision of revisions(input, before, change)) {
    if (search && !search.take()) return;
    const { decision, futureDecisions, days } = forwardPlan(revision.input, before.calendar, search ? "search" : "plan");
    const result = { decision, futureDecisions };
    if (!applicable(change, before, result, revision.actionId)) continue;
    const shortageAfter = shortage(result, taskId);
    const outlook = decision.outlooks.find(o => o.taskId === taskId)?.outlook;
    const fits = !shortageAfter && outlook !== "unknown" && outlook !== "overdue";
    if (search && !fits && shortageAfter >= (best?.shortageAfter ?? search.improveOn)) continue;
    const displacedTasks = displaced(input, before, result, taskId);
    if (search && displacedTasks.length) continue;
    decision.milestones = milestonesFor(revision.input, days, result);
    const violations = [...verifyDecision(revision.input, result), ...displacedTasks];
    if (search && violations.length) continue;
    const resolves = !violations.length && fits;
    const trial = { ...revision, ...result, violations, shortageAfter, resolves };
    if (resolves) return trial;
    if (!best || violations.length < best.violations.length ||
      (violations.length === best.violations.length && shortageAfter < best.shortageAfter)) best = trial;
  }
  return best;
}

export function tryChange(input: EngineInput, change: PlanChange): Trial {
  const before = projectWork(input);
  const { taskId } = change;
  return evaluateChange(input, before, change) ?? {
    input, decision: before.decision, futureDecisions: before.futureDecisions,
    violations: [{ date: input.date, kind: "invalid_change", taskId }], shortageAfter: shortage(before, taskId), resolves: false,
  };
}
