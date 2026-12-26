import { taskKindSpec } from "@felsmata/rhythm";
import { z } from "zod";
import { isTaskKind } from "../tasks/task-plan";

export const WEIGHT_CHANGES = ["skip", "restore"] as const;
export type WeightChange = typeof WEIGHT_CHANGES[number];

const MIN_MULTIPLIER = 0.25;
const MAX_MULTIPLIER = 4;

/** 通話の項目に保存する進め方の変更。multiplier と skip は finish の時点で計算した、反映後の値。 */
export const callWeight = z.object({
  kind: z.string(),
  phaseKey: z.string(),
  // 旧 API で確認待ちになっている項目も読み取れるようにする。
  change: z.enum([...WEIGHT_CHANGES, "shorter", "longer"]),
  multiplier: z.number().min(MIN_MULTIPLIER).max(MAX_MULTIPLIER),
  skip: z.boolean(),
}).refine((weight) => isKnownTarget(weight.kind, weight.phaseKey));
export type CallWeight = z.infer<typeof callWeight>;

export interface RequestedWeight { kind: string; phaseKey: string; change: WeightChange }
export interface CurrentWeight { kind: string; phase_key: string; multiplier: number; skip: boolean; source?: "call" | "actuals" }

function isKnownTarget(kind: string, phaseKey: string): boolean {
  if (!isTaskKind(kind)) return false;
  return phaseKey === "*" || taskKindSpec(kind).phases.some((phase) => phase.key === phaseKey);
}

/** 通話から新しく変更するのは個別の工程の省略とその解除だけ。旧版向けの倍率は保持する。 */
export function reflectWeight(
  request: RequestedWeight, current: readonly CurrentWeight[],
): { weight: CallWeight; title: string } | null {
  if (!isTaskKind(request.kind)) return null;
  const spec = taskKindSpec(request.kind);
  const phase = spec.phases.find(item => item.key === request.phaseKey && item.skippable);
  if (!phase) return null;
  const previous = current.find(row => row.kind === request.kind && row.phase_key === phase.key && row.source !== "actuals");
  const skip = request.change === "skip";
  const title = `『${spec.label}』の『${phase.name}』${skip ? "を省略する" : "の省略を取り消す"}`;
  return { weight: { ...request, multiplier: previous?.multiplier ?? 1, skip }, title };
}

/** 同じ(類型, 工程)の変更が複数あれば、最後の1件だけ残す。 */
export function lastWeightOnly<T extends { detail: { weight: CallWeight | null } }>(rows: readonly T[]): T[] {
  const key = (weight: CallWeight) => `${weight.kind}:${weight.phaseKey}`;
  const last = new Map<string, T>();
  for (const row of rows) if (row.detail.weight) last.set(key(row.detail.weight), row);
  return rows.filter((row) => !row.detail.weight || last.get(key(row.detail.weight)) === row);
}
