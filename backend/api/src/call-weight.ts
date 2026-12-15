import { taskKindSpec } from "@felsmata/rhythm";
import { z } from "zod";
import { isTaskKind } from "./task-plan";

export const WEIGHT_CHANGES = ["skip", "shorter", "longer", "restore"] as const;
export type WeightChange = typeof WEIGHT_CHANGES[number];

/** 類型全体にかかる重みの工程名。 */
export const ALL_PHASES = "*";
const SHORTER = 0.75;
const LONGER = 1.5;
const MIN_MULTIPLIER = 0.25;
const MAX_MULTIPLIER = 4;

/** 通話の項目に保存する進め方の変更。multiplier と skip は finish の時点で計算した、反映後の値。 */
export const callWeight = z.object({
  kind: z.string(),
  phaseKey: z.string(),
  change: z.enum(WEIGHT_CHANGES),
  multiplier: z.number().min(MIN_MULTIPLIER).max(MAX_MULTIPLIER),
  skip: z.boolean(),
}).refine((weight) => isKnownTarget(weight.kind, weight.phaseKey));
export type CallWeight = z.infer<typeof callWeight>;

export interface RequestedWeight { kind: string; phaseKey: string; change: WeightChange }
export interface CurrentWeight { kind: string; phase_key: string; multiplier: number; skip: boolean; source?: "call" | "actuals" }

function isKnownTarget(kind: string, phaseKey: string): boolean {
  if (!isTaskKind(kind)) return false;
  return phaseKey === ALL_PHASES || taskKindSpec(kind).phases.some((phase) => phase.key === phaseKey);
}

export const clampMultiplier = (value: number) => Number(Math.min(MAX_MULTIPLIER, Math.max(MIN_MULTIPLIER, value)).toFixed(2));

const VERBS: Record<WeightChange, string> = {
  skip: "を省略する", shorter: "を短めに見積もる", longer: "を長めに見積もる", restore: "を基準に戻す",
};

/**
 * 話に出た進め方の変更を、いまの重みから反映後の値にする。
 * 表に無い類型・工程、省略できない工程や類型全体の省略は null(ふつうの記憶として残す)。
 */
export function reflectWeight(
  request: RequestedWeight, current: readonly CurrentWeight[],
): { weight: CallWeight; title: string } | null {
  if (!isTaskKind(request.kind)) return null;
  const spec = taskKindSpec(request.kind);
  const phase = spec.phases.find((item) => item.key === request.phaseKey);
  if (request.phaseKey !== ALL_PHASES && !phase) return null;
  if (request.change === "skip" && !phase?.skippable) return null;

  const row = current.find((item) => item.kind === request.kind && item.phase_key === request.phaseKey);
  const base = row?.multiplier ?? 1;
  const changed = {
    skip: { multiplier: base, skip: true },
    shorter: { multiplier: clampMultiplier(base * SHORTER), skip: false },
    longer: { multiplier: clampMultiplier(base * LONGER), skip: false },
    restore: { multiplier: 1, skip: false },
  }[request.change];
  const subject = phase ? `『${spec.label}』の『${phase.name}』` : `『${spec.label}』全体`;
  return { weight: { ...request, ...changed }, title: `${subject}${VERBS[request.change]}` };
}

/** 同じ(類型, 工程)の変更が複数あれば、最後の1件だけ残す。 */
export function lastWeightOnly<T extends { detail: { weight: CallWeight | null } }>(rows: readonly T[]): T[] {
  const key = (weight: CallWeight) => `${weight.kind}:${weight.phaseKey}`;
  const last = new Map<string, T>();
  for (const row of rows) if (row.detail.weight) last.set(key(row.detail.weight), row);
  return rows.filter((row) => !row.detail.weight || last.get(key(row.detail.weight)) === row);
}
