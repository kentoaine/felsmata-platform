import { z } from "zod";
import type { NodeRow, TaskWithTree } from "../../src/models";
import { actionSize, taskBrief } from "../../src/models";
import { keptAfterReplacement, retainedNodes } from "../../src/tasks/task-tree";

const incoming = z.strictObject({
  key: z.string(), parent_key: z.string().nullable(), parent_id: z.uuid().nullable(),
  title: z.string(), is_action: z.boolean(), done_criteria: z.string().nullable(), phase_key: z.string().nullable(),
  after: z.string().array().optional(), needs: z.string().array().optional(), skippable: z.boolean().optional(),
}).extend(actionSize.partial().shape).array();
const args = z.strictObject({
  p_task_id: z.uuid(),
  p_expected_done_ids: z.uuid().array(),
  p_expected_updated_at: z.string(),
  p_kind: z.string().nullable(),
  p_quantity: z.number().int().nullable(),
  p_goal: z.string(),
  p_nodes: z.union([incoming, z.strictObject({ brief: taskBrief, nodes: incoming })]),
});

export const unsized = {
  minutes: null, minutes_source: null, demand_cognitive: null, demand_physical: null, demand_emotional: null,
  splittable: null, ai_assist: null, place: null,
};

export function fakeNode(task: TaskWithTree, title: string, properties: Partial<NodeRow> = {}) {
  const siblings = task.fm_task_nodes.filter(n => n.parent_id === (properties.parent_id ?? null));
  const node: NodeRow = {
    id: crypto.randomUUID(), task_id: task.id, title, position: Math.max(-1, ...siblings.map(n => n.position)) + 1,
    is_action: true, parent_id: null, done_criteria: null, done_at: null, phase_key: null, origin: "ai",
    ...unsized, ...properties,
  };
  task.fm_task_nodes.push(node);
  return node;
}

export function project(task: TaskWithTree) {
  task.updated_at = new Date(Date.parse(task.updated_at) + 1).toISOString();
  task.fm_task_steps = [];
  function visit(parent: string | null) {
    const siblings = task.fm_task_nodes.filter(n => n.parent_id === parent).sort((a, b) => a.position - b.position);
    for (const node of siblings) {
      if (!node.is_action) visit(node.id);
      else task.fm_task_steps.push({
        id: node.id, task_id: task.id, title: node.title, minutes: 25, done_at: node.done_at,
        position: task.fm_task_steps.length, phase_id: task.fm_task_phases.find(p => p.id === parent)?.id ?? null,
      });
    }
  }
  visit(null);
}

export function fakeReplaceTree(task: TaskWithTree | undefined, body: unknown, linkedNodes?: string[]) {
  const change = args.parse(body);
  if (!task || task.id !== change.p_task_id) return null;
  const done = task.fm_task_nodes.filter(n => n.is_action && n.done_at).map(n => n.id);
  if (task.status !== "open" || task.updated_at !== change.p_expected_updated_at
    || done.length !== change.p_expected_done_ids.length || done.some(id => !change.p_expected_done_ids.includes(id))) {
    return { conflict: true };
  }
  const nodes = Array.isArray(change.p_nodes) ? change.p_nodes : change.p_nodes.nodes;
  if (!Array.isArray(change.p_nodes)) task.brief = change.p_nodes.brief;
  const keep = keptAfterReplacement(task.fm_task_nodes, retainedNodes(task.fm_task_nodes, new Set(linkedNodes)).rows, nodes);
  task.fm_task_nodes = task.fm_task_nodes.filter(n => keep.has(n));
  const keptIds = new Set(task.fm_task_nodes.map(n => n.id));
  for (const node of task.fm_task_nodes) if (node.after_ids) node.after_ids = node.after_ids.filter(id => keptIds.has(id));
  const ids = new Map(nodes.map(n => [n.key, crypto.randomUUID()]));
  for (const n of nodes) {
    const { key, parent_key, title, after, ...properties } = n;
    const parent = parent_key ? ids.get(parent_key) ?? null : n.parent_id;
    const dependencies = after ? { after_ids: after.map(id => ids.get(id) ?? id) } : {};
    fakeNode(task, title, { ...properties, id: ids.get(key), parent_id: parent, ...dependencies });
  }
  task.kind = change.p_kind;
  task.quantity = change.p_quantity;
  task.goal ||= change.p_goal;
  task.decompose_failed = false;
  project(task);
  return { nodes: nodes.length, actions: nodes.filter(node => node.is_action).length };
}

const editArgs = z.strictObject({
  p_task_id: z.uuid(), p_node_id: z.uuid().nullable(), p_expected_updated_at: z.string(),
  p_change: z.strictObject({
    parent_id: z.uuid().nullish(), is_action: z.boolean().optional(), title: z.string().optional(),
    done_criteria: z.string().nullish(), position: z.number().int().optional(), done_at: z.string().nullish(),
    plan_date: z.string().optional(), archive: z.literal(true).optional(),
    progress_percent: z.literal([0, 25, 50, 75]).optional(),
  }),
});

export function fakeEditNode(task: TaskWithTree | undefined, body: unknown) {
  const { p_task_id, p_node_id, p_change: change, p_expected_updated_at } = editArgs.parse(body);
  if (!task || task.id !== p_task_id) return null;
  if (task.updated_at !== p_expected_updated_at) return false;
  const undo = task.status === "done" && p_node_id && change.done_at === null
    && Object.keys(change).every(key => key === "done_at" || key === "plan_date");
  if (task.status !== "open" && !undo) return false;
  const node = p_node_id ? task.fm_task_nodes.find(n => n.id === p_node_id) : fakeNode(task, change.title ?? "", {
    is_action: change.is_action, parent_id: change.parent_id ?? null, origin: "user",
  });
  if (!node) return null;
  if (undo && !node.is_action) return false;
  if (change.archive && (task.fm_task_nodes.some(n => n.parent_id === node.id)
    || (node.is_action && !task.fm_task_nodes.some(n => n !== node && n.is_action && !n.done_at)))) return false;
  const before = { ...node };
  if (change.progress_percent !== undefined) {
    if (!node.is_action || node.done_at || Object.keys(change).length !== 1) return false;
    node.progress_percent = change.progress_percent;
    node.origin = "user";
  }
  if (change.title) node.title = change.title;
  if (change.done_criteria) node.done_criteria = change.done_criteria;
  if (change.position !== undefined) {
    const siblings = task.fm_task_nodes.filter(n => n !== node && n.parent_id === node.parent_id).sort((a, b) => a.position - b.position);
    siblings.splice(change.position, 0, node);
    siblings.forEach((n, index) => { n.position = index; });
  }
  if (node.title !== before.title || node.done_criteria !== before.done_criteria || node.position !== before.position
    || node.parent_id !== before.parent_id) node.origin = "user";
  if (change.done_at !== undefined) {
    node.done_at = change.done_at;
    const done = task.fm_task_nodes.filter(n => n.is_action).every(n => n.done_at);
    task.status = done ? "done" : "open";
    task.completed_at = done ? node.done_at : null;
  }
  if (change.archive) task.fm_task_nodes = task.fm_task_nodes.filter(n => n !== node);
  project(task);
  return true;
}
