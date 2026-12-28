import type { DayDecision } from "@felsmata/rhythm";
import type { DayPlanInput } from "./day-plan";
import type { Candidate, QuestionInput } from "./day-questions";
import type { ActionProgress, ProgressAnswer } from "./progress-history";
import { subject } from "./question-text";

export interface ProgressCheck extends ActionProgress {
  criterion: "a" | "b";
  date: string;
}

const options: { id: ProgressAnswer; label: string; outcome: string }[] = [
  { id: "done", label: "できた", outcome: "この一歩だけを完了にする。" },
  { id: "not_yet", label: "まだ", outcome: "残りはそのまま。" },
  { id: "breakdown", label: "分け直す", outcome: "この一歩を分け直す候補にする。" },
];

function improves(before: DayDecision, after: DayDecision, taskId: string) {
  const next = new Map(after.outlooks.map(row => [row.taskId, row.outlook]));
  return before.outlooks.some(row => {
    const result = next.get(row.taskId) ?? (row.taskId === taskId ? "ok" : undefined);
    return (row.outlook === "short" && (result === "tight" || result === "ok"))
      || (row.outlook === "tight" && result === "ok");
  });
}

export function progressQuestions({ day, decision, state, progress, input }: QuestionInput): Candidate[] {
  const history = state.progress;
  if (!history || !progress || input.habit?.historyUnavailable) return [];
  if (!state.answering && history.asked.some(q => q.plan_date === day.engine.date)) return [];
  const atRisk = decision.outlooks.some(o => o.outlook === "short" || o.outlook === "tight");
  const tasks = new Map(day.open.map(t => [t.id, t]));
  return progress.flatMap((step): Candidate[] => {
    if (step.state === "done") return [];
    const { taskId, actionId } = step;
    const date = day.engine.date;
    if (!state.answering && state.previous?.get(taskId)?.offered_question?.includes("-" + date + "-")) return [];
    const id = "progress-" + actionId + "-" + date;
    const last = history.asked.find(q => q.action_id === actionId);
    if (state.answering) {
      if (id !== state.answering || last?.question_id !== id || last.answer || last.asked_state !== step.state) return [];
    } else if (last?.asked_state === step.state) return [];
    const repeated = step.state !== "in_progress" && (history.placements.get(actionId)?.dates.size ?? 0) >= 3;
    if (!atRisk && !repeated) return [];
    const task = tasks.get(taskId);
    const action = task?.fm_task_nodes?.find(n => n.id === actionId && n.is_action);
    if (!task?.updated_at || !action) return [];
    return [{
      id, topic: "progress", taskId, dueAt: task.due_at ? Date.parse(task.due_at) : null,
      text: subject(action.title) + "はできた？",
      progress: { ...step, date, criterion: repeated ? "b" : "a" },
      choices: options.map(({ id, label, outcome }) => ({
        id, label, outcome, effect: {}, progress: { date, answer: id },
        applicable: id === "done" && !repeated ? after => improves(decision, after, taskId) : undefined,
      })),
    }];
  });
}

export function withDoneAction(input: DayPlanInput, { taskId, actionId }: ProgressCheck): DayPlanInput {
  return {
    ...input,
    tasks: input.tasks.map(task => task.id !== taskId ? task : {
      ...task,
      fm_task_nodes: task.fm_task_nodes?.map(n => n.id === actionId ? { ...n, done_at: input.now } : n),
    }),
  };
}
