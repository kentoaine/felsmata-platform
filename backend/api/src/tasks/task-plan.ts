import { TASK_KINDS, type PhaseWeight, type TaskKind, type TaskKindSpec } from "@felsmata/rhythm";
import { z } from "zod";
import type { CurrentWeight } from "../calls/call-weight";
import type { Db } from "../db";
import { HttpError } from "../http";

export const weightRow = z.object({
  kind: z.string(),
  phase_key: z.string(),
  multiplier: z.number(),
  skip: z.boolean(),
  source: z.enum(["call", "actuals"]),
  updated_at: z.string(),
});

export function requireQuantityInRange(spec: TaskKindSpec, quantity: number | null): void {
  if (quantity !== null && (quantity < 1 || quantity > spec.maxQuantity)) throw new HttpError(422, "quantity_out_of_range");
}

export async function loadCallWeights(db: Db) {
  return db.select("fm_task_kind_weights", "select=*&source=eq.call", weightRow);
}

export function phaseWeight(row: CurrentWeight): PhaseWeight {
  return { phaseKey: row.phase_key, multiplier: row.multiplier, skip: row.skip };
}

export async function loadWeights(db: Db, kind: TaskKind): Promise<PhaseWeight[]> {
  const rows = await db.select("fm_task_kind_weights", `select=*&kind=eq.${kind}`, weightRow);
  return rows.map(phaseWeight);
}

export function isTaskKind(value: unknown): value is TaskKind {
  return TASK_KINDS.some((kind) => kind === value);
}

/** LLM の量が類型の範囲に収まるときだけ使う。範囲外を最大に切ると、字数のような大きな量が別の量になるので、既定の量に任せる。 */
export function inRangeQuantity(spec: TaskKindSpec, quantity: number | null): number | null {
  if (quantity === null) return null;
  const rounded = Math.round(quantity);
  return rounded >= 1 && rounded <= spec.maxQuantity ? rounded : null;
}
