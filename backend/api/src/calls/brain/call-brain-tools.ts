import type { z } from "zod";
import type { CallContext, ToolOutput } from "../../mcp/agent-tools";
import { type CallCandidate, type CheckedPlan, refreshCandidate, trialPlan, type trialKind, type TrialResult } from "./call-brain-plan";
import { titleSimilarity } from "../../tasks/decomposition-context";
import { HttpError } from "../../http";
import { memoryKey } from "../../memory/memory-matching";

export interface CallToolState {
  text: string;
  known: readonly string[];
  plan?: CheckedPlan | Omit<CheckedPlan, "engine">;
  selection?: CallCandidate;
  trial?: TrialResult;
}

function state(ctx: CallContext) {
  ctx.signal?.throwIfAborted();
  if (!ctx.brain) throw new HttpError(403, "call_required");
  return ctx.brain;
}

export function findKnown(known: readonly string[], query: string) {
  const key = memoryKey(query);
  if (!key) return [];
  return known.map(body => ({
    body, score: memoryKey(body).includes(key) ? 1 : titleSimilarity(key, body),
  })).filter(item => item.score >= 0.12).sort((a, b) => b.score - a.score).slice(0, 4).map(item => item.body);
}

export function recall(ctx: CallContext, query: string): ToolOutput {
  const matches = findKnown(state(ctx).known, query);
  return { forModel: { approved: matches }, structured: { count: matches.length } };
}

export function tryPlan(ctx: CallContext, { task, kind }: { task: string; kind: z.infer<typeof trialKind> }): ToolOutput {
  const turn = state(ctx);
  const trial = turn.plan && "engine" in turn.plan ? trialPlan(turn.plan, task, kind, turn.text) : { outcome: "unknown" } as const;
  turn.trial = trial;
  return {
    forModel: { outcome: trial.outcome, candidateId: trial.outcome === "unknown" ? undefined : trial.candidate?.id },
    structured: { trial },
  };
}

export function propose(ctx: CallContext, id: string): ToolOutput {
  const turn = state(ctx);
  const plan = turn.plan;
  const selected = plan?.candidates.find(item => item.id === id);
  if (!plan || !selected) return {
    forModel: { code: "unknown_candidate", fix: "この通話の候補一覧にある candidateId を指定してください。" },
    structured: {},
  };
  const candidate = "engine" in plan ? refreshCandidate(plan, selected) : selected;
  turn.selection = candidate;
  return { forModel: { candidateId: candidate.id }, structured: { candidate } };
}
