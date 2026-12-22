import { fitToPhase, taskKindSpec } from "@felsmata/rhythm";
import { minutesFromPhases, phaseEstimates } from "./action-works";
import { contextText } from "./context-items";
import { compact } from "./placement-rule";
import { writtenQuantity } from "./task-kind-text";
import { isTaskKind } from "./task-plan";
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

type PlanNode = NonNullable<PlanningTask["fm_task_nodes"]>[number];

function resized(task: PlanningTask, quantity: number) {
  if (quantity === task.quantity) return [];
  const nodes = task.fm_task_nodes ?? [];
  const estimates = phaseEstimates({ ...task, quantity });
  const sizes = minutesFromPhases(nodes, estimates);
  if (!nodes.some(n => n.phase_key)) {
    const actions = nodes.filter(n => n.is_action);
    const total = [...estimates.values()].reduce((sum, phase) => sum + phase.minutes, 0);
    const minutes = fitToPhase(actions.map(node => node.minutes), total);
    actions.forEach((node, i) => {
      const value = minutes?.[i];
      if (value) sizes.set(node.id, value);
    });
  }
  return nodes.flatMap(node => {
    const minutes = sizes.get(node.id);
    if (!minutes || minutes === node.minutes || node.done_at || node.minutes_source === "stated" || node.minutes_source === "observed") return [];
    return [{ id: node.id, minutes }];
  });
}

function activeTree(nodes: PlanNode[]) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const active = new Set<PlanNode>();
  for (const action of nodes) {
    if (!action.is_action || action.done_at) continue;
    let node: PlanNode | undefined = action;
    while (node && !active.has(node)) {
      active.add(node);
      node = node.parent_id ? byId.get(node.parent_id) : undefined;
    }
  }
  return [...active].filter(node => !node.done_at);
}

function moveFirst(active: PlanNode[], label: string) {
  const key = compact(label).replace(/から(?:始める)?$/u, "").replace(/を/gu, "");
  if (key.length < 2) return;
  const matches = active.filter(n => compact(n.title).replace(/を/gu, "").startsWith(key));
  const first = matches[0];
  if (matches.length !== 1 || !first) return;
  const siblings = active.filter(n => n.parent_id === first.parent_id).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const order = [first, ...siblings.filter(n => n !== first)];
  return order.flatMap((node, i) => {
    const position = siblings[i]?.position;
    return position === undefined || position === node.position ? [] : [{ id: node.id, position }];
  });
}

function taskCandidate(task: PlanningTask, prompt: TaskQuestionRow, { now, timeZone }: QuestionInput["day"]["engine"]): Candidate[] {
  if (!task.updated_at) return [];
  const base = { id: task.id, updated_at: task.updated_at };
  const dueAt = task.due_at ? Date.parse(task.due_at) : null;
  const name = subject(task.title);
  const choices: Choice[] = [];
  let expiresAt = dueAt && dueAt > now ? dueAt : undefined;
  let ask: Candidate["ask"];
  const add = (option: number, id: string, label: string, changes: Omit<TaskChange, "id" | "updated_at">) => {
    if (choices.some(c => c.id === id)) return;
    choices.push({ id, label, effect: { task: { ...base, ...changes }, question: { id: prompt.id, option } } });
  };
  if (asksDeadline.test(prompt.question)) {
    ask = what => `${what}の見通しが変わるけど、${what === name ? "" : name + "の"}締切はいつに決まった？`;
    for (const [option, label] of prompt.options.entries()) {
      const due_at = deadlineFrom(label, now, timeZone);
      if (!due_at || Date.parse(due_at) <= now) continue;
      const at = Date.parse(due_at);
      expiresAt = Math.min(expiresAt ?? Infinity, at);
      add(option, "due-" + String(at), deadlineLabel(at, timeZone), { due_at });
    }
  } else if (/どこから|先に|最初|始め|順番|工程/u.test(prompt.question)) {
    ask = what => `${name}は${what}の順が変わるけど、どこから始める？`;
    const active = activeTree(task.fm_task_nodes ?? []);
    for (const [option, label] of prompt.options.entries()) {
      if (!contextText(label) || /[。！？!?]/u.test(label)) continue;
      const nodes = moveFirst(active, label);
      if (nodes) add(option, "first-" + String(option), label, { nodes });
    }
  } else if (isTaskKind(task.kind)) {
    const { unit } = taskKindSpec(task.kind);
    ask = what => `${what}の予定が変わるけど、${what === name ? "" : name + "は"}何${unit}で計画する？`;
    for (const [option, label] of prompt.options.entries()) {
      const quantity = writtenQuantity(task.kind, label);
      if (!quantity || !contextText(label) || compact(label).replace(/,/gu, "").match(/\d+/gu)?.length !== 1) continue;
      add(option, "count-" + String(quantity), String(quantity) + unit + "で計算", { quantity, nodes: resized(task, quantity) });
    }
  } else return [];
  if (!choices.length) return [];
  choices.push({ id: "decline", label: "このままにする", effect: { task: base, question: { id: prompt.id } } });
  return [{ id: "task-" + prompt.id, topic: "task", taskId: task.id, dueAt, choices, expiresAt, ask }];
}

export function taskQuestions({ day }: QuestionInput): Candidate[] {
  return day.open.flatMap(task => (task.fm_task_questions ?? []).flatMap(prompt => taskCandidate(task, prompt, day.engine)));
}
