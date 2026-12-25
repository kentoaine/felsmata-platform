import type { ActionWork } from "../action-work.js";
import type { EngineTask } from "./types.js";

export function prerequisites(actions: ActionWork[], index: number) {
  return actions[index]?.after ?? actions.slice(0, index).map(a => a.id);
}

export function orderedTask(task: EngineTask, priority?: (action: ActionWork) => number): EngineTask {
  if (!task.actions.some(a => a.after !== undefined)) return task;
  const pending = task.actions.map((action, i) => ({
    ...action, after: prerequisites(task.actions, i),
  }));
  if (priority) {
    const rank = new Map(pending.map(a => [a.id, priority(a)]));
    pending.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  }
  const ready = new Set<string>();
  const actions: ActionWork[] = [];
  while (pending.length) {
    const i = pending.findIndex(a => a.after.every(id => ready.has(id)));
    if (i === -1) break;
    const [next] = pending.splice(i, 1);
    if (!next) break;
    ready.add(next.id);
    actions.push(next);
  }
  return { ...task, actions: [...actions, ...pending] };
}

export function ancestors(task: EngineTask, ids: string[]) {
  const needed = new Set(ids);
  for (const action of [...task.actions].reverse()) {
    if (needed.has(action.id)) for (const id of action.after ?? []) needed.add(id);
  }
  return needed;
}
