import { asksDeadline, deadlineFrom, deadlineLabel } from "./answer-deadline";
import type { DayPlanInput } from "./day-plan";
import type { Candidate, Choice, QuestionInput } from "./day-questions";
import type { PlanningTask, TaskQuestionRow } from "./models";
import { subject } from "./question-text";

export interface TaskChange {
  id: string;
  updated_at: string;
  due_at?: string;
  planned_at?: null;
  quantity?: number;
  nodes?: { id: string; minutes?: number; position?: number; prep_requested?: true }[];
}

export function withTaskChange(input: DayPlanInput, change: TaskChange | undefined): DayPlanInput {
  if (!change) return input;
  const { nodes, ...fields } = change;
  const tasks = input.tasks.map(task => {
    if (task.id !== fields.id) return task;
    const tree = task.fm_task_nodes?.map(node => {
      const edit = nodes?.find(patch => patch.id === node.id);
      if (!edit) return node;
      return { ...node, ...edit, minutes_source: edit.minutes ? "table" as const : node.minutes_source };
    });
    return { ...task, ...fields, fm_task_nodes: tree };
  });
  return { ...input, tasks };
}

function taskCandidate(task: PlanningTask, prompt: TaskQuestionRow, { now, timeZone }: QuestionInput["day"]["engine"]): Candidate[] {
  if (!task.updated_at) return [];
  const base = { id: task.id, updated_at: task.updated_at };
  const dueAt = task.due_at ? Date.parse(task.due_at) : null;
  const choices: Choice[] = [];
  let expiresAt = Infinity;
  if (!asksDeadline.test(prompt.question)) return [];
  for (const [option, label] of prompt.options.entries()) {
    const due_at = deadlineFrom(label, now, timeZone);
    if (!due_at || Date.parse(due_at) <= now) continue;
    const id = "due-" + String(Date.parse(due_at));
    if (choices.some(c => c.id === id)) continue;
    expiresAt = Math.min(expiresAt, Date.parse(due_at));
    choices.push({
      id, label: deadlineLabel(Date.parse(due_at), timeZone),
      effect: { task: { ...base, due_at }, question: { id: prompt.id, option } },
    });
  }
  if (!choices.length) return [];
  choices.push({ id: "decline", label: "このままにする", effect: { task: base, question: { id: prompt.id } } });
  return [{
    id: "task-" + prompt.id, topic: "task", taskId: task.id, dueAt, choices, expiresAt,
    ask: what => `${what}の見通しが変わるけど、${what === subject(task.title) ? "" : subject(task.title) + "の"}締切はいつに決まった？`,
  }];
}

export function taskQuestions({ day }: QuestionInput): Candidate[] {
  return day.open.flatMap(task => (task.fm_task_questions ?? []).flatMap(prompt => taskCandidate(task, prompt, day.engine)));
}
