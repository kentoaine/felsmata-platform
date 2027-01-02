import { comparePlanIds, type EngineTask } from "@felsmata/rhythm";
import { z } from "zod";
import { planningFields, planningNode, type PlanningTask } from "../models";
import type { DayPlanInput } from "./day-plan";

export const sameLink = z.object({
  kind: z.string(), state: z.string(), from_missing: z.boolean(), to_missing: z.boolean(),
  from_task: z.uuid(), to_task: z.uuid(), from_node: z.uuid().nullable(), to_node: z.uuid().nullable(),
});
export type SameLink = z.infer<typeof sameLink>;
export const counterpart = planningFields.pick({ id: true, status: true, completed_at: true }).extend({
  fm_task_nodes: planningNode.pick({ id: true, done_at: true }).array(),
});
export type Counterpart = z.infer<typeof counterpart>;

export function confirmedSame(link: SameLink) {
  return link.kind === "same" && link.state === "confirmed" && !link.from_missing && !link.to_missing;
}

// 関係を読む順にかかわらず、同じ集合の最小 ID を代表にする。
class Equivalence {
  private readonly parents = new Map<string, string>();

  root(id: string) {
    let root = id;
    let parent = this.parents.get(root);
    while (parent) {
      root = parent;
      parent = this.parents.get(root);
    }
    if (id !== root) this.parents.set(id, root);
    return root;
  }

  join(a: string, b: string) {
    const left = this.root(a), right = this.root(b);
    if (left < right) this.parents.set(right, left);
    if (right < left) this.parents.set(left, right);
  }
}

export function sameWork(input: DayPlanInput) {
  const links = input.sameLinks?.filter(confirmedSame);
  if (!links?.length) return { remaining: (open: PlanningTask[]) => open, collapse: (work: EngineTask[]) => work };
  const tasks = new Equivalence(), nodes = new Equivalence();
  for (const link of links) {
    if (link.from_node && link.to_node) nodes.join(link.from_node, link.to_node);
    else if (!link.from_node && !link.to_node) tasks.join(link.from_task, link.to_task);
  }
  const rows = [...input.tasks, ...(input.counterparts ?? [])];
  const done = new Set(rows.filter(t => t.status === "done" || t.completed_at).map(t => tasks.root(t.id)));
  const finished = new Map<string, string>();
  for (const task of rows) {
    const completed = done.has(tasks.root(task.id)) ? task.completed_at ?? input.now : null;
    for (const node of task.fm_task_nodes ?? []) {
      const at = node.done_at ?? completed;
      if (!at) continue;
      const key = nodes.root(node.id);
      const prior = finished.get(key);
      if (!prior || at < prior) finished.set(key, at);
    }
  }

  function remaining(open: PlanningTask[]) {
    return open.filter(t => !done.has(tasks.root(t.id))).map(task => {
      if (!finished.size || !task.fm_task_nodes) return task;
      return { ...task, fm_task_nodes: task.fm_task_nodes.map(node => {
        const at = finished.get(nodes.root(node.id));
        return at && !node.done_at ? { ...node, done_at: at } : node;
      }) };
    });
  }

  function collapse(work: EngineTask[]) {
    const fixed = new Set(input.tasks.filter(t => t.planned_at).map(t => t.id));
    const protectedTask = (t: EngineTask) => fixed.has(t.id) || !!t.teamLinked;
    // 先に残す木を決め、同じ木ですべての行動を引き受けられる場合だけまとめる。
    const ordered = [...work].sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)
      || (a.notBefore ?? -Infinity) - (b.notBefore ?? -Infinity)
      || b.actions.length - a.actions.length || Number(protectedTask(b)) - Number(protectedTask(a))
      || comparePlanIds(a.id, b.id));
    const kept = new Set<string>();
    const covers = new Map<string, Map<string, string>[]>();
    const minutes = new Map<string, number>();
    for (const task of ordered) {
      const keys = task.actions.map(action => nodes.root(action.id));
      const cover = !protectedTask(task) && covers.get(keys[0] ?? "")?.find(tree => keys.every(key => tree.has(key)));
      if (!cover) {
        kept.add(task.id);
        // 省く側に開始指定はない。開始を待つ木では代替できない。
        if (task.notBefore !== undefined) continue;
        const tree = new Map(task.actions.map(action => [nodes.root(action.id), action.id]));
        for (const key of tree.keys()) {
          const candidates = covers.get(key) ?? [];
          candidates.push(tree);
          covers.set(key, candidates);
        }
        continue;
      }
      for (const action of task.actions) {
        const target = cover.get(nodes.root(action.id));
        if (target) minutes.set(target, Math.max(minutes.get(target) ?? 0, action.minutes));
      }
    }
    return work.filter(t => kept.has(t.id)).map(task => ({
      ...task, actions: task.actions.map(a => ({ ...a, minutes: Math.max(a.minutes, minutes.get(a.id) ?? 0) })),
    }));
  }
  return { remaining, collapse };
}
