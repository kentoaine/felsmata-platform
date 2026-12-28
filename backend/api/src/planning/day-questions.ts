import { compareAnswers, type DayDecision } from "@felsmata/rhythm";
import type { AnswerEffect } from "./answer-record";
import type { ContextItem } from "../memory/context-items";
import type { DayPlanInput } from "./day-plan";
import { prepareDay, type PreparedDay } from "./day-projection";
import { contextQuestions, eveningQuestions, withTimeChange, type TimeChange } from "./time-questions";
import { taskQuestions, withTaskChange } from "../tasks/task-choices";
import { shortageQuestions } from "./shortage-questions";
import { planChange } from "./question-text";
import { progressQuestions, withDoneAction, type ProgressCheck } from "./progress-questions";
import type { ActionProgress, PreviousOutlook, ProgressAnswer, ProgressHistory } from "./progress-history";

export interface Question {
  id: string;
  text: string;
  options: { id: string; label: string; outcome: string }[];
  topic: "shortage" | "context" | "task" | "evening" | "progress";
  taskId?: string;
  contextId?: string;
  contact: boolean;
  expiresAt?: number;
}

export interface QuestionState {
  pending: ContextItem[];
  preparationGrant?: boolean;
  answered: ReadonlyMap<string, string>;
  previous?: ReadonlyMap<string, PreviousOutlook>;
  progress?: ProgressHistory;
  answering?: string;
}

export interface Choice {
  id: string;
  label: string;
  effect: AnswerEffect;
  progress?: { date: string; answer: ProgressAnswer };
  outcome?: string;
  time?: TimeChange;
  applicable?: (decision: DayDecision) => boolean;
}

export type Candidate = Omit<Question, "options" | "contact"> & {
  dueAt?: number | null;
  progress?: ProgressCheck;
  choices: Choice[];
};
export interface Selection { question: Question; choices: Choice[]; progress?: ProgressCheck }
export interface QuestionInput {
  input: DayPlanInput; day: PreparedDay; decision: DayDecision; state: QuestionState; progress?: ActionProgress[];
}

const sources: ((data: QuestionInput) => Candidate[])[] = [
  shortageQuestions,
  progressQuestions,
  contextQuestions,
  taskQuestions,
  eveningQuestions,
];

export function chooseQuestion(input: DayPlanInput, day: PreparedDay, decision: DayDecision, state: QuestionState,
  progress?: ActionProgress[]): Selection | undefined {
  const candidates = sources.flatMap(source => source({ input, day, decision, state, progress }))
    .filter(q => !state.answering || q.id === state.answering)
    .filter(q => !q.taskId || !day.paused.has(q.taskId))
    .filter(q => !state.answered.has(q.id) && (q.expiresAt === undefined || q.expiresAt > day.engine.now));
  if (!candidates.length) return;
  const { card, contact } = compareAnswers(day.engine, candidates.map(({ id, dueAt, choices, progress }) => ({
    id, dueAt, progress: progress?.criterion, answers: choices.map(choice => {
      if (progress && choice.progress?.answer === "done") {
        return { id: choice.id, input: () => prepareDay(withDoneAction(input, progress), day).engine, applicable: choice.applicable };
      }
      const trial = withTimeChange(withTaskChange(input, choice.effect.task), choice.time, day);
      const engine = trial === input ? day.engine : prepareDay(trial, trial.events === input.events ? day : undefined).engine;
      return { id: choice.id, input: engine, applicable: choice.applicable };
    }),
  })), "trial");
  const candidate = candidates.find(q => q.id === card?.id);
  if (!card || !candidate) return;
  const { text, id, topic, taskId, contextId, expiresAt } = candidate;
  const changes = card.answers.map(answer => ({ ...planChange(decision, answer.decision, input), id: answer.id, score: answer.score }));
  if (!candidate.progress && !changes.some(a => a.score === card.score && a.what)) return;
  const choices = candidate.choices.filter(choice => changes.some(a => a.id === choice.id));
  const options = choices.flatMap(({ id, label, outcome }) => {
    const result = changes.find(a => a.id === id);
    return result ? [{ id, label, outcome: outcome ?? result.outcome }] : [];
  });
  const question = { id, topic, taskId, contextId, expiresAt, text, options, contact: !candidate.progress && contact !== null };
  return { question, choices, progress: candidate.progress };
}
