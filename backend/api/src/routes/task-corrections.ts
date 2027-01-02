import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";

const id = z.uuid().toLowerCase();
const timestamp = z.iso.datetime({ offset: true });
const operation = { operationId: id, factAt: timestamp };
const target = z.strictObject({ taskId: id, version: timestamp });
const endpoint = target.extend({ nodeId: id.optional() });
const correction = z.discriminatedUnion("kind", [
  z.strictObject({
    ...operation, kind: z.literal("separate_pair"), target: endpoint, other: endpoint, occurrence: z.iso.date().optional(),
  }),
  z.strictObject({
    ...operation, kind: z.enum(["set_start", "set_deadline"]), target, occurrence: z.iso.date(), valueAt: timestamp,
  }),
  z.strictObject({ ...operation, kind: z.literal("revoke"), revokesId: id }),
]).refine(input => input.kind !== "separate_pair" ||
  (!!input.target.nodeId === !!input.other.nodeId &&
    (input.target.taskId !== input.other.taskId || input.target.nodeId !== input.other.nodeId)));

const active = z.object({
  id, kind: z.enum(["separate_pair", "set_start", "set_deadline"]), fact_at: timestamp,
  task_id: id, task_version: timestamp, node_id: id.nullable(),
  other_task_id: id.nullable(), other_version: timestamp.nullable(), other_node_id: id.nullable(),
  occurrence: z.iso.date().nullable(), value_at: timestamp.nullable(),
  priority: z.literal("owner"), prevent_merge: z.boolean(),
});
const state = z.object({ startAt: timestamp.nullable(), dueAt: timestamp.nullable(), corrections: active.array() });
const scope = z.strictObject({ taskId: id, occurrence: z.iso.date() });

export const taskCorrections = new Hono<AppEnv>()
  .post("/task-corrections", zValidator("json", correction), async c => {
    const input = c.req.valid("json");
    const args = { p_operation_id: input.operationId, p_kind: input.kind, p_fact_at: input.factAt };
    // 版の照合は再送の判定後に同じトランザクションで行う。削除後の再送も元の結果を返せる。
    const change = input.kind === "revoke" ? { p_revokes_id: input.revokesId } : {
      p_task_id: input.target.taskId, p_task_version: input.target.version, p_occurrence: input.occurrence,
      ...(input.kind === "separate_pair" ? {
        p_node_id: input.target.nodeId, p_other_task_id: input.other.taskId,
        p_other_version: input.other.version, p_other_node_id: input.other.nodeId,
      } : { p_value_at: input.valueAt }),
    };
    const correctionId = await c.var.db.rpc("fm_record_task_correction", { ...args, ...change }, id);
    return c.json({ id: correctionId });
  })
  .get("/task-corrections", zValidator("query", scope), async c => {
    const { taskId, occurrence } = c.req.valid("query");
    const result = await c.var.db.rpc("fm_task_correction_state", {
      p_task_id: taskId, p_occurrence: occurrence,
    }, state.nullable());
    if (!result) throw new HttpError(404, "not_found");
    return c.json(result);
  });
