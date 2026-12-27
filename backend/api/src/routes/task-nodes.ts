import { planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { syncAgreedStarts } from "../planning/agreed-starts";
import { syncTaskContact } from "../calls/scheduling/task-contact";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory/memory-background";
import { normalizedId, nodeRow, type NodeRow, type TaskWithTree } from "../models";
import { oneTask } from "../tasks/task-data";
import { siblingKey, TREE_LIMITS } from "../tasks/task-tree";

const title = z.string().trim().min(1).max(120);
const criteria = z.string().trim().min(1).max(400);
const position = z.int32().nonnegative().optional();
const newNode = z.strictObject({
  title, isAction: z.boolean(), doneCriteria: criteria.nullish(), position, parentId: z.uuid().toLowerCase().nullish(),
}).refine(node => node.isAction === (node.doneCriteria == null));
const editPatch = z.strictObject({
  title: title.optional(), doneCriteria: criteria.optional(), position, done: z.boolean().optional(),
  progressPercent: nodeRow.shape.progress_percent,
}).refine(value => Object.keys(value).length > 0 && (value.progressPercent === undefined || Object.keys(value).length === 1));
const patch = z.union([editPatch, z.strictObject({ prepRequested: z.boolean() })]);
const preparationResult = z.enum(["saved", "node_not_found", "task_changed", "ai_consent_required", "preparation_connection_required"]);

async function findNode(db: Db, nodeId: string) {
  const [visible] = await db.select("fm_task_nodes", `select=task_id&id=eq.${nodeId}&archived_at=is.null`, nodeRow.pick({ task_id: true }));
  if (!visible) throw new HttpError(404, "node_not_found");
  const task = await oneTask(db, visible.task_id);
  const node = task.fm_task_nodes.find(n => n.id === nodeId);
  if (!node) throw new HttpError(404, "node_not_found");
  return { task, node };
}

function checkTitle(nodes: NodeRow[], name: string, parentId: string | null, except?: string) {
  const key = siblingKey(name);
  if (nodes.some(n => n.id !== except && n.parent_id === parentId && siblingKey(n.title) === key)) {
    throw new HttpError(409, "duplicate_node");
  }
}

function checkAddition(task: TaskWithTree, input: z.infer<typeof newNode>) {
  if (task.status !== "open") throw new HttpError(409, "task_changed");
  const nodes = task.fm_task_nodes;
  let parentId = input.parentId;
  let depth = 1;
  while (parentId) {
    const parent = nodes.find(n => n.id === parentId);
    if (!parent) throw new HttpError(404, "node_not_found");
    if (parent.is_action) throw new HttpError(422, "invalid_parent");
    parentId = parent.parent_id;
    depth++;
  }
  if (depth > TREE_LIMITS.depth || (!input.isAction && depth === TREE_LIMITS.depth)
    || nodes.length >= TREE_LIMITS.nodes || (input.isAction && nodes.filter(n => n.is_action).length >= TREE_LIMITS.actions)) {
    throw new HttpError(422, "tree_limit");
  }
  checkTitle(nodes, input.title, input.parentId ?? null);
}

async function edit(db: Db, task: TaskWithTree, nodeId: string | null, change: object) {
  const saved = await db.rpc("fm_edit_task_node", {
    p_task_id: task.id, p_node_id: nodeId, p_expected_updated_at: task.updated_at, p_change: change,
  }, z.boolean().nullable());
  if (saved === null) throw new HttpError(404, "node_not_found");
  if (!saved) throw new HttpError(409, "task_changed");
}

export const nodes = new Hono<AppEnv>()
  .post("/tasks/:id/nodes", zValidator("param", normalizedId), zValidator("json", newNode), async (c) => {
    const task = await oneTask(c.var.db, c.req.valid("param").id);
    const input = c.req.valid("json");
    checkAddition(task, input);
    await edit(c.var.db, task, null, {
      parent_id: input.parentId ?? null, title: input.title, is_action: input.isAction,
      done_criteria: input.doneCriteria ?? null, position: input.position,
    });
    return c.json(await oneTask(c.var.db, task.id), 201);
  })
  .patch("/nodes/:id", zValidator("param", normalizedId), zValidator("json", patch), async (c) => {
    const { task, node } = await findNode(c.var.db, c.req.valid("param").id);
    const input = c.req.valid("json");
    if ("prepRequested" in input) {
      if (task.status !== "open" || task.completed_at || node.preparation) throw new HttpError(409, "task_changed");
      if (!node.is_action || node.done_at !== null) throw new HttpError(422, "invalid_node_change");
      const result = await c.var.db.rpc("fm_set_preparation_request", {
        p_task_id: task.id, p_node_id: node.id, p_expected_updated_at: task.updated_at, p_requested: input.prepRequested,
      }, preparationResult);
      if (result === "node_not_found") throw new HttpError(404, result);
      if (result === "task_changed") throw new HttpError(409, result);
      if (result !== "saved") throw new HttpError(403, result);
      return c.json(await oneTask(c.var.db, task.id));
    }
    const undo = task.status === "done" && node.is_action && input.done === false && Object.keys(input).length === 1;
    if (task.status !== "open" && !undo) throw new HttpError(409, "task_changed");
    if ((node.is_action && input.doneCriteria !== undefined) || (!node.is_action && input.done !== undefined)
        || (input.progressPercent !== undefined && (!node.is_action || node.done_at !== null))) {
      throw new HttpError(422, "invalid_node_change");
    }
    if (input.title) checkTitle(task.fm_task_nodes, input.title, node.parent_id, node.id);
    const now = new Date().toISOString();
    await edit(c.var.db, task, node.id, {
      title: input.title, done_criteria: input.doneCriteria, position: input.position,
      progress_percent: input.progressPercent,
      ...(input.done === undefined ? {} : { done_at: input.done ? now : null, plan_date: planDateFor(now, c.env.TIME_ZONE) }),
    });
    const result = await oneTask(c.var.db, task.id);
    if (undo) indexAfterSave(c);
    if (input.done !== undefined && (result.status !== task.status || result.planned_at)) {
      await syncTaskContact(c.var.db, c.env, c.var.user.userId, { changed: result });
    }
    if (result.planned_at && result.status !== task.status) await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    return c.json(result);
  })
  .delete("/nodes/:id", zValidator("param", normalizedId), async (c) => {
    const { task, node } = await findNode(c.var.db, c.req.valid("param").id);
    if (task.status !== "open") throw new HttpError(409, "task_changed");
    if (task.fm_task_nodes.some(n => n.parent_id === node.id)) throw new HttpError(409, "node_has_children");
    if (node.is_action && !task.fm_task_nodes.some(n => n.id !== node.id && n.is_action && !n.done_at)) {
      throw new HttpError(409, "last_action");
    }
    await edit(c.var.db, task, node.id, { archive: true });
    return c.body(null, 204);
  });
