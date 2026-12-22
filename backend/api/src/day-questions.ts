import { compareAnswers, type DayDecision } from "@felsmata/rhythm";
import type { ContextItem } from "./context-items";
import type { DayPlanInput } from "./day-plan";
import { prepareDay, type PreparedDay } from "./day-projection";
import { contextQuestions, eveningQuestions, withTimeChange, type TimeChange } from "./time-questions";
import { taskQuestions, withTaskChange, type TaskChange } from "./task-choices";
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
}

export type Candidate = Omit<Question, "text" | "options" | "contact"> & {
  ask: (change: string) => string;
  dueAt?: number | null;
  choices: Choice[];
};
export interface Selection { question: Question; choices: Choice[] }
export interface QuestionInput { input: DayPlanInput; day: PreparedDay; decision: DayDecision; state: QuestionState }

const sources: ((data: QuestionInput) => Candidate[])[] = [
  contextQuestions,
  taskQuestions,
  eveningQuestions,
];

export function chooseQuestion(input: DayPlanInput, day: PreparedDay, decision: DayDecision, state: QuestionState): Selection | undefined {
  const candidates = sources.flatMap(source => source({ input, day, decision, state }))
    .filter(q => !state.answered.has(q.id) && (q.expiresAt === undefined || q.expiresAt > day.engine.now));
  if (!candidates.length) return;
  const { ranked, card } = compareAnswers(day.engine, candidates.map(({ id, dueAt, choices }) => ({
    id, dueAt, answers: choices.map(choice => {
      const trial = withTimeChange(withTaskChange(input, choice.effect.task), choice.time, day);
      return { id: choice.id, input: trial === input ? day.engine : prepareDay(trial, trial.events === input.events ? day : undefined).engine };
    }),
  })));
  if (!card) return;
  for (const impact of ranked) {
    const candidate = candidates.find(q => q.id === impact.id);
    if (!candidate || impact.score < 2) continue;
    const { choices, ask, id, topic, taskId, contextId, expiresAt } = candidate;
    const changes = impact.answers.map(answer => ({ ...planChange(decision, answer.decision, input), ...answer }));
    const strongest = changes.find(a => a.score === impact.score && a.what);
    if (!strongest) continue;
    const options = choices.flatMap(({ id, label }) => {
      const result = changes.find(a => a.id === id);
      return result ? [{ id, label, outcome: result.outcome }] : [];
    });
    const question = { id, topic, taskId, contextId, expiresAt, text: ask(strongest.what), options, contact: impact.score >= 3 };
    return { question, choices };
  }
}
