import type { ActionWork } from "../action-work.js";
import type { EngineTask } from "./types.js";

export function prerequisites(actions: ActionWork[], index: number) {
  return actions[index]?.after ?? actions.slice(0, index).map(a => a.id);
}

export function firstReadyAction(task: EngineTask) {
  return task.actions.find((_, i) => prerequisites(task.actions, i).length === 0);
}

type Step = ActionWork & { after: string[] };

function topological(steps: Step[]) {
  const pending = [...steps];
  const ready = new Set<string>();
  const actions: Step[] = [];
  while (pending.length) {
    const i = pending.findIndex(a => a.after.every(id => ready.has(id)));
    if (i === -1) break;
    const [next] = pending.splice(i, 1);
    if (!next) break;
    ready.add(next.id);
    actions.push(next);
  }
  return { actions, pending };
}

function stepsFor(task: EngineTask) {
  return task.actions.map((action, i) => ({ ...action, after: prerequisites(task.actions, i) }));
}

export function reachableTask(task: EngineTask) {
  if (!task.actions.some(a => a.after?.length)) return task;
  const { actions, pending } = topological(stepsFor(task));
  return pending.length ? { ...task, actions } : task;
}

function ordered(steps: Step[]) {
  const { actions, pending } = topological(steps);
  return [...actions, ...pending];
}

export function orderedTask(task: EngineTask, priority?: (action: ActionWork) => number): EngineTask {
  if (!task.actions.some(a => a.after !== undefined)) return task;
  const steps = stepsFor(task);
  const actions = ordered(steps);
  if (!priority) return { ...task, actions };
  const rank = new Map(steps.map(a => [a.id, priority(a)]));
  for (const action of actions.reverse()) {
    for (const id of action.after) rank.set(id, Math.min(rank.get(id) ?? Infinity, rank.get(action.id) ?? Infinity));
  }
  steps.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return { ...task, actions: ordered(steps) };
}

export function ancestors(task: EngineTask, ids: string[]) {
  const needed = new Set(ids);
  for (const action of [...task.actions].reverse()) {
    if (needed.has(action.id)) for (const id of action.after ?? []) needed.add(id);
  }
  return needed;
}
