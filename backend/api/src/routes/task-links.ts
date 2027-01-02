import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";
import { normalizedId } from "../models";

const id = z.uuid().toLowerCase();
const version = z.iso.datetime({ offset: true });
const endpoint = z.strictObject({ taskId: id, nodeId: id.nullish(), version });
const kind = z.enum(["part", "requires", "before", "same"]);
const field = z.string().trim().min(1).max(400);
const claim = z.strictObject({
  occurrence: field, outcomeId: field, acceptance: field, scope: field.optional(),
  recipient: field.optional(), owner: field.optional(), edition: field.optional(),
});
const evidence = z.union([
  z.strictObject({ source: z.literal("suggestion") }),
  z.strictObject({ source: z.literal("owner") }),
  z.strictObject({ source: z.literal("owner"), from: claim, to: claim }),
]);

export const taskLinkInput = z.strictObject({
  operationId: id, from: endpoint, to: endpoint, kind, evidence, waitMinutes: z.int32().nonnegative().default(0),
}).refine(link => {
  if (link.from.taskId === link.to.taskId || (link.kind !== "before" && link.waitMinutes !== 0)) return false;
  if (link.evidence.source === "suggestion") return true;
  if (!("from" in link.evidence)) return link.kind !== "same";
  const node = link.from.nodeId != null;
  return link.kind === "same" && node === (link.to.nodeId != null)
    && node === (link.evidence.from.scope !== undefined) && node === (link.evidence.to.scope !== undefined);
});

const result = z.enum(["confirmed", "candidate", "rejected", "invalid_link", "endpoint_not_found",
  "task_changed", "link_conflict", "link_cycle", "expired", "unknown"]);
const row = z.object({
  state: z.enum(["confirmed", "unknown"]), prerequisite: z.enum(["pending", "satisfied", "unknown"]).nullable(),
  from_missing: z.boolean(), to_missing: z.boolean(),
  id, kind, from_task: id, from_node: id.nullable(), from_version: version,
  to_task: id, to_node: id.nullable(), to_version: version, wait_minutes: z.int32().nonnegative(),
});

export const taskLinks = new Hono<AppEnv>()
  .post("/task-links", zValidator("json", taskLinkInput), async c => {
    const { operationId, from, to, kind, waitMinutes, evidence } = c.req.valid("json");
    const state = await c.var.db.rpc("fm_add_task_link", {
      p_id: operationId, p_kind: kind, p_wait_minutes: waitMinutes, p_evidence: evidence,
      p_from_task: from.taskId, p_from_node: from.nodeId ?? null, p_from_version: from.version,
      p_to_task: to.taskId, p_to_node: to.nodeId ?? null, p_to_version: to.version,
    }, result);
    if (state === "invalid_link") throw new HttpError(400, state);
    if (state === "endpoint_not_found") throw new HttpError(404, state);
    if (state === "rejected") return c.json({ id: operationId, state, reason: "conflicting_fields" });
    if (state !== "confirmed" && state !== "candidate" && state !== "unknown") throw new HttpError(409, state);
    return c.json({ id: operationId, state });
  })
  .get("/tasks/:id/links", zValidator("param", normalizedId), async c => {
    const { id } = c.req.valid("param");
    const rows = await c.var.db.selectAll("fm_current_task_links",
      `select=${Object.keys(row.shape).join(",")}&or=(from_task.eq.${id},to_task.eq.${id})&order=id`, row);
    return c.json({ links: rows.map(link => ({
      id: link.id, kind: link.kind, state: link.state, prerequisite: link.prerequisite, waitMinutes: link.wait_minutes,
      from: { taskId: link.from_task, nodeId: link.from_node, version: link.from_version, missing: link.from_missing },
      to: { taskId: link.to_task, nodeId: link.to_node, version: link.to_version, missing: link.to_missing },
    })) });
  })
  .delete("/task-links/:id", zValidator("param", normalizedId), async c => {
    const removed = await c.var.db.rpc("fm_remove_task_link", { p_id: c.req.valid("param").id }, z.boolean());
    if (!removed) throw new HttpError(404, "link_not_found");
    return c.body(null, 204);
  });
