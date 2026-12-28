import { withoutInterval } from "../day.js";
import { MINUTE } from "../time.js";
import { projectWork } from "./decide.js";
import { comparePlanIds } from "./order.js";
import type { DayDecision, EngineInput, Next } from "./types.js";

const MAX_ANSWER_REPLANS = 128;

export interface QuestionCandidate {
  id: string;
  dueAt?: number | null;
  progress?: "a" | "b";
  answers: { id: string; input: EngineInput | (() => EngineInput); applicable?: (decision: DayDecision) => boolean }[];
}

export interface QuestionImpact {
  id: string;
  score: number;
  answers: { id: string; score: number; decision: DayDecision }[];
}

export interface AnswerComparison {
  ranked: QuestionImpact[];
  card: QuestionImpact | null;
  contact: QuestionImpact | null;
}

function nextActionId(next: Next) {
  return "block" in next ? next.block.actionId : undefined;
}

function change(before: DayDecision, after: DayDecision, answer: EngineInput) {
  const next = before.next.kind !== after.next.kind || nextActionId(before.next) !== nextActionId(after.next);
  const outlooks = new Map(after.outlooks.map(row => [row.taskId, row.outlook]));
  const outlook = before.outlooks.length !== outlooks.size
    || before.outlooks.some(row => outlooks.get(row.taskId) !== row.outlook);
  const nowBusy = answer.days[0]?.free.reduce((blocks, free) => withoutInterval(blocks, free), before.blocks);
  let moved = 0;
  for (const block of before.blocks) {
    const same = after.blocks.find(b => b.actionId === block.actionId && b.part.index === block.part.index);
    if (same && Math.abs(same.start - block.start) >= 30 * MINUTE) moved++;
  }
  return (next ? 3 : 0) + (outlook ? 3 : 0) + (nowBusy?.length ? 2 : 0) + Math.min(3, moved);
}

export function compareAnswers(input: EngineInput, questions: readonly QuestionCandidate[]): AnswerComparison {
  const before = projectWork(input);
  const ordered = [...questions].sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity));
  let remaining = MAX_ANSWER_REPLANS;
  const ranked = ordered.flatMap(question => {
    const trials = question.answers.filter(answer => answer.input !== input).length;
    if (trials > remaining) return [];
    remaining -= trials;
    const answers = question.answers.flatMap(answer => {
      const proposed = typeof answer.input === "function" ? answer.input() : answer.input;
      const after = proposed === input ? before : projectWork(proposed);
      if (answer.applicable && !answer.applicable(after.expectedDecision)) return [];
      const impact = after === before ? 0 : change(before.expectedDecision, after.expectedDecision, proposed);
      const score = question.progress && after !== before && (impact || question.progress === "b") ? 2 : impact;
      return [{ id: answer.id, score, decision: after.decision }];
    });
    const score = Math.max(0, ...answers.map(a => a.score));
    return { id: question.id, dueAt: question.dueAt ?? Infinity, score, answers };
  }).filter(q => q.score > 0)
    .sort((a, b) => b.score - a.score || a.dueAt - b.dueAt || comparePlanIds(a.id, b.id))
    .map(({ id, score, answers }) => ({ id, score, answers }));
  const best = ranked[0];
  return { ranked, card: best && best.score >= 2 ? best : null, contact: best && best.score >= 3 ? best : null };
}
