import { compareAnswers, type DayDecision } from "@felsmata/rhythm";
import type { ContextItem } from "./context-items";
import type { DayPlanInput } from "./day-plan";
import { prepareDay, type PreparedDay } from "./day-projection";
import { contextQuestions, eveningQuestions, withTimeChange, type TimeChange } from "./time-questions";
import { taskQuestions, withTaskChange, type TaskChange } from "./task-choices";
import { shortageQuestions } from "./shortage-questions";
import { planChange } from "./question-text";

export interface Question {
  id: string;
  text: string;
  options: { id: string; label: string; outcome: string }[];
  topic: "shortage" | "context" | "task" | "evening";
  taskId?: string;
  contextId?: string;
  contact: boolean;
  expiresAt?: number;
}

export interface QuestionState {
  pending: ContextItem[];
  preparationGrant?: boolean;
  answered: ReadonlyMap<string, string>;
}

export interface Choice {
  id: string;
  label: string;
  effect: {
    context?: { id: string; accept: boolean };
    task?: TaskChange;
    question?: { id: string; option?: number; answer?: string };
  };
  time?: TimeChange;
  applicable?: (decision: DayDecision) => boolean;
}

export type Candidate = Omit<Question, "text" | "options" | "contact"> & {
  ask: (change: string) => string;
  dueAt?: number | null;
  choices: Choice[];
};
export interface Selection { question: Question; choices: Choice[] }
export interface QuestionInput { input: DayPlanInput; day: PreparedDay; decision: DayDecision; state: QuestionState }

const sources: ((data: QuestionInput) => Candidate[])[] = [
  shortageQuestions,
  contextQuestions,
  taskQuestions,
  eveningQuestions,
];

export function chooseQuestion(input: DayPlanInput, day: PreparedDay, decision: DayDecision, state: QuestionState): Selection | undefined {
  const candidates = sources.flatMap(source => source({ input, day, decision, state }))
    .filter(q => !state.answered.has(q.id) && (q.expiresAt === undefined || q.expiresAt > day.engine.now));
  if (!candidates.length) return;
  const { card, contact } = compareAnswers(day.engine, candidates.map(({ id, dueAt, choices }) => ({
    id, dueAt, answers: choices.map(choice => {
      const trial = withTimeChange(withTaskChange(input, choice.effect.task), choice.time, day);
      const engine = trial === input ? day.engine : prepareDay(trial, trial.events === input.events ? day : undefined).engine;
      return { id: choice.id, input: engine, applicable: choice.applicable };
    }),
  })));
  const candidate = candidates.find(q => q.id === card?.id);
  if (!card || !candidate) return;
  const { ask, id, topic, taskId, contextId, expiresAt } = candidate;
  const changes = card.answers.map(answer => ({ ...planChange(decision, answer.decision, input), id: answer.id, score: answer.score }));
  const strongest = changes.find(a => a.score === card.score && a.what);
  if (!strongest) return;
  const choices = candidate.choices.filter(choice => changes.some(a => a.id === choice.id));
  const options = choices.flatMap(({ id, label }) => {
    const result = changes.find(a => a.id === id);
    return result ? [{ id, label, outcome: result.outcome }] : [];
  });
  const question = { id, topic, taskId, contextId, expiresAt, text: ask(strongest.what), options, contact: contact !== null };
  return { question, choices };
}
