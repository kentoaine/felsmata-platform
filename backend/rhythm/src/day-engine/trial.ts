import { spent } from "./budget.js";
import { revisions, type Revision } from "./changes.js";
import { forwardPlan, projectWork, replayDelay } from "./decide.js";
import { milestonesFor } from "./milestones.js";
import { setStartDays } from "./start-by.js";
import type { EngineInput, PlanChange, Projection } from "./types.js";
import { displaced, shortage } from "./verification-projection.js";
import { verifyDecision, type Violation } from "./verify.js";

export interface Trial extends Projection, Revision {
  violations: Violation[];
  shortageAfter: number;
  resolves: boolean;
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

interface Search {
  take: () => boolean;
  improveOn: number;
}

export function evaluateChange(input: EngineInput, before: ReturnType<typeof projectWork>, change: PlanChange, search?: Search) {
  const { taskId } = change;
  let best: Trial | undefined;
  for (const revision of revisions(input, before, change)) {
    if (search && !search.take()) return;
    const improveOn = best?.shortageAfter ?? search?.improveOn ?? 0;
    const revised = search ? forwardPlan(revision.input, before.calendar, "search", { taskId, improveOn })
      : forwardPlan(revision.input, before.calendar);
    if (!revised) continue;
    const { decision, futureDecisions, days } = revised;
    const result = { decision, futureDecisions };
    if (!applicable(change, before, result, revision.actionId)) continue;
    const shortageAfter = shortage(result, taskId);
    const outlook = decision.outlooks.find(o => o.taskId === taskId)?.outlook;
    const fits = !shortageAfter && outlook !== "unknown" && outlook !== "overdue";
    if (search && !fits && shortageAfter >= improveOn) continue;
    const displacedTasks = displaced(input, before, result, taskId);
    if (search && displacedTasks.length) continue;
    decision.milestones = milestonesFor(revision.input, days, result, search ? undefined : replayDelay).milestones;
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
  const before = projectWork(input, "trial");
  const trial = evaluateChange(input, before, change);
  if (trial) {
    setStartDays(trial.input, before.calendar, trial, replayDelay);
    return trial;
  }
  const { decision, futureDecisions } = projectWork(input);
  const { taskId } = change;
  return {
    input, decision, futureDecisions,
    violations: [{ date: input.date, kind: "invalid_change", taskId }], shortageAfter: shortage(before, taskId), resolves: false,
  };
}
