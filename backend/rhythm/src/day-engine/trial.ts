import { duration } from "./budget.js";
import { revisions, type Revision } from "./changes.js";
import { projectSchedule } from "./decide.js";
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
  if (change.kind === "earlier") {
    const today = (p: Projection) => p.decision.outlooks.find(o => o.taskId === change.taskId)?.todayMinutes ?? 0;
    return today(revised) - today(before) === change.minutesToday;
  }
  if (change.kind === "move" || change.kind === "split") {
    const placed = [decision, ...futureDecisions].filter(d => d.blocks.some(b => b.actionId === actionId));
    return change.kind === "split" ? placed.length > 1 : placed.length > 0 && placed[0] !== decision;
  }
  if (change.kind === "place") return decision.blocks.some(b => b.actionId === actionId && b.agreed);
  return true;
}

export function evaluateChange(input: EngineInput, before: Projection, change: PlanChange): Trial {
  const { taskId } = change;
  let best: Trial | undefined;
  for (const revision of revisions(input, before, change)) {
    const { decision, futureDecisions } = projectSchedule(revision.input);
    const result = { decision, futureDecisions };
    if (!applicable(change, before, result, revision.actionId)) continue;
    const violations = verifyDecision(revision.input, result);
    for (const row of before.decision.outlooks) {
      if (row.taskId === taskId || row.outlook === "unknown") continue;
      if (shortage(result, row.taskId) > shortage(before, row.taskId)) {
        violations.push({ date: input.date, kind: "displaced", taskId: row.taskId });
      }
    }
    const shortageAfter = shortage(result, taskId);
    const outlook = decision.outlooks.find(o => o.taskId === taskId)?.outlook;
    const resolves = !violations.length && !shortageAfter && outlook !== "unknown" && outlook !== "overdue";
    const trial = { ...revision, ...result, violations, shortageAfter, resolves };
    if (resolves) return trial;
    if (!best || violations.length < best.violations.length ||
      (violations.length === best.violations.length && shortageAfter < best.shortageAfter)) best = trial;
  }
  return best ?? {
    input, decision: before.decision, futureDecisions: before.futureDecisions,
    violations: [{ date: input.date, kind: "invalid_change", taskId }], shortageAfter: shortage(before, taskId), resolves: false,
  };
}

export function tryChange(input: EngineInput, change: PlanChange): Trial {
  return evaluateChange(input, projectSchedule(input), change);
}
