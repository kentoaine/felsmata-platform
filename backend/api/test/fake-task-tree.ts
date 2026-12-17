import { z } from "zod";
import type { NodeRow, TaskWithTree } from "../src/models";

const args = z.strictObject({
  p_task_id: z.uuid(),
  p_expected_done_ids: z.uuid().array(),
  p_expected_updated_at: z.string(),
  p_kind: z.string().nullable(),
  p_quantity: z.number().int().nullable(),
  p_goal: z.string(),
  p_nodes: z.strictObject({
    key: z.string(), parent_key: z.string().nullable(), parent_id: z.uuid().nullable(),
    title: z.string(), is_action: z.boolean(), done_criteria: z.string().nullable(), phase_key: z.string().nullable(),
  }).array(),
});

export function fakeNode(task: TaskWithTree, title: string, properties: Partial<NodeRow> = {}) {
  const node: NodeRow = {
    id: crypto.randomUUID(), task_id: task.id, title, position: task.fm_task_nodes.length,
    is_action: true, parent_id: null, done_criteria: null, done_at: null, phase_key: null, origin: "ai", ...properties,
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

export function fakeReplaceTree(task: TaskWithTree | undefined, body: unknown) {
  const change = args.parse(body);
  if (!task || task.id !== change.p_task_id) return null;
  const done = task.fm_task_nodes.filter(n => n.is_action && n.done_at).map(n => n.id);
  if (task.status === "done" || task.updated_at !== change.p_expected_updated_at
    || done.length !== change.p_expected_done_ids.length || done.some(id => !change.p_expected_done_ids.includes(id))) {
    return { conflict: true };
  }
  const keep = new Set(task.fm_task_nodes.filter(n => n.origin === "user" || done.includes(n.id)).map(n => n.id));
  for (const id of keep) {
    const parent = task.fm_task_nodes.find(n => n.id === id)?.parent_id;
    if (parent) keep.add(parent);
  }
  task.fm_task_nodes = task.fm_task_nodes.filter(n => keep.has(n.id));
  const ids = new Map(change.p_nodes.map(n => [n.key, crypto.randomUUID()]));
  for (const n of change.p_nodes) {
    const parent = n.parent_key ? ids.get(n.parent_key) ?? null : n.parent_id;
    const positions = task.fm_task_nodes.filter(item => item.parent_id === parent).map(item => item.position);
    fakeNode(task, n.title, {
      id: ids.get(n.key), parent_id: parent, position: Math.max(-1, ...positions) + 1,
      is_action: n.is_action, phase_key: n.phase_key, done_criteria: n.done_criteria,
    });
  }
  task.kind = change.p_kind;
  task.quantity = change.p_quantity;
  task.goal ||= change.p_goal;
  task.decompose_failed = false;
  project(task);
  return { nodes: change.p_nodes.length, actions: change.p_nodes.filter(node => node.is_action).length };
}

const editArgs = z.strictObject({
  p_task_id: z.uuid(), p_node_id: z.uuid().nullable(), p_expected_updated_at: z.string(),
  p_change: z.strictObject({
    parent_id: z.uuid().nullish(), is_action: z.boolean().optional(), title: z.string().optional(),
    done_criteria: z.string().nullish(), position: z.number().int().optional(), done_at: z.string().nullish(),
    plan_date: z.string().optional(), archive: z.literal(true).optional(),
  }),
});

export function fakeEditNode(task: TaskWithTree | undefined, body: unknown) {
  const { p_task_id, p_node_id, p_change: change, p_expected_updated_at } = editArgs.parse(body);
  if (!task || task.id !== p_task_id) return null;
  if (task.updated_at !== p_expected_updated_at) return false;
  const node = p_node_id ? task.fm_task_nodes.find(n => n.id === p_node_id) : fakeNode(task, change.title ?? "", {
    is_action: change.is_action, parent_id: change.parent_id ?? null,
  });
  if (!node) return null;
  node.origin = "user";
  if (change.title) node.title = change.title;
  if (change.done_criteria) node.done_criteria = change.done_criteria;
  if (change.position !== undefined) {
    const siblings = task.fm_task_nodes.filter(n => n !== node && n.parent_id === node.parent_id).sort((a, b) => a.position - b.position);
    siblings.splice(change.position, 0, node);
    siblings.forEach((n, index) => { n.position = index; });
  }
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
