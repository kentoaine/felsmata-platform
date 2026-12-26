import { TASK_KIND_TABLE, TASK_KINDS, estimateTask, taskKindSpec } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { weightRow, loadWeights, requireQuantityInRange } from "../tasks/task-plan";

const keyPattern = /^[a-z][a-z0-9_]{1,31}$/;
const weightKey = z.object({
  kind: z.string().regex(keyPattern),
  phaseKey: z.string().regex(/^([a-z][a-z0-9_]{1,31}|\*|@actuals)$/),
});
const estimateInput = z.object({
  kind: z.enum(TASK_KINDS),
  quantity: z.number().int().min(1).optional(),
});

export const taskKinds = new Hono<AppEnv>()
  .get("/task-kinds", (c) => c.json({
    kinds: TASK_KIND_TABLE.map((spec) => ({
      kind: spec.kind,
      label: spec.label,
      unit: spec.unit,
      defaultQuantity: spec.defaultQuantity,
      maxQuantity: spec.maxQuantity,
      phases: spec.phases.map((phase) => ({ key: phase.key, name: phase.name, todo: phase.todo, skippable: phase.skippable })),
      sources: spec.sources,
    })),
  }))
  .post("/tasks/estimate", zValidator("json", estimateInput), async (c) => {
    const input = c.req.valid("json");
    const spec = taskKindSpec(input.kind);
    requireQuantityInRange(spec, input.quantity ?? null);
    const estimate = estimateTask(spec, input.quantity ?? null, await loadWeights(c.var.db, input.kind));
    return c.json({
      kind: estimate.kind,
      quantity: estimate.quantity,
      totalMinutes: estimate.totalMinutes,
      capped: estimate.capped,
      phases: estimate.phases.map((phase) => ({ key: phase.key, name: phase.name, minutes: phase.minutes, skipped: phase.skipped })),
    });
  })
  .get("/task-weights", async (c) => {
    const rows = await c.var.db.select("fm_task_kind_weights", "select=*&order=kind.asc,phase_key.asc", weightRow);
    return c.json({
      weights: rows.map((row) => ({
        kind: row.kind, phaseKey: row.phase_key, multiplier: row.multiplier, skip: row.skip,
        source: row.source, updatedAt: row.updated_at,
      })),
    });
  })
  .delete("/task-weights/:kind/:phaseKey", zValidator("param", weightKey), async (c) => {
    const { kind, phaseKey } = c.req.valid("param");
    await c.var.db.remove("fm_task_kind_weights", `kind=eq.${kind}&phase_key=eq.${encodeURIComponent(phaseKey)}`);
    return c.body(null, 204);
  });
