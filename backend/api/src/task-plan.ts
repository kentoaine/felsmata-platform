import {
  TASK_KINDS, estimateTask, planSteps, taskKindSpec,
  type PhaseWeight, type TaskEstimate, type TaskKind, type TaskKindSpec,
} from "@felsmata/rhythm";
import { z } from "zod";
import type { CurrentWeight } from "./call-weight";
import type { Db } from "./db";
import type { Env } from "./env";
import { HttpError } from "./http";
import { taskRow, type TaskWithSteps } from "./models";
import { askStructured } from "./openai";

const CLASSIFY_TIMEOUT_MS = 20_000;
const SCALE_RANGE = { min: 0.5, max: 3, step: 0.05 } as const;
const TITLE_CHARS = 120;
const GOAL_CHARS = 200;

export type EstimateSource = NonNullable<z.infer<typeof taskRow>["estimate_source"]>;

export const weightRow = z.object({
  kind: z.string(),
  phase_key: z.string(),
  multiplier: z.number(),
  skip: z.boolean(),
  source: z.enum(["call", "actuals"]),
  updated_at: z.string(),
});

const replaceResult = z.union([
  z.object({ conflict: z.literal(true) }),
  z.object({ steps: z.number().int() }),
]).nullable();

const classification = z.object({
  kind: z.enum(TASK_KINDS).describe("もっとも近い類型"),
  quantity: z.number().int().nullable().describe("枚数・ページ数・問数などの量。分からなければ null"),
  scale: z.number().describe("表の基準に対する本人の作業量の倍率。基準どおりなら 1"),
  goal: z.string().describe("このタスクが終わったと言える状態を、数や形で確かめられる一文で"),
});

const stepTitles = z.object({
  goal: z.string().describe("このタスクが終わったと言える状態を、数や形で確かめられる一文で"),
  phases: z.array(z.object({
    key: z.string(),
    stepTitles: z.array(z.string().describe("動詞で始まる具体的な一歩")),
  })),
});

export interface PlanSettings {
  kind: TaskKind;
  quantity: number | null;
  scale: number | null;
  source: EstimateSource;
  goal: string;
}

export interface TaskContext {
  /** 本人について長く覚えていること。 */
  memories: string[];
  category: string | null;
}

export type SaveOutcome = "saved" | "conflict" | "missing";

const NO_HEALTH_ADVICE = "健康や体調についての助言は書かない。";

export function requireQuantityInRange(spec: TaskKindSpec, quantity: number | null): void {
  if (quantity !== null && (quantity < 1 || quantity > spec.maxQuantity)) throw new HttpError(422, "quantity_out_of_range");
}

export async function loadAllWeights(db: Db) {
  return db.select("fm_task_kind_weights", "select=*", weightRow);
}

export function phaseWeight(row: CurrentWeight): PhaseWeight {
  return { phaseKey: row.phase_key, multiplier: row.multiplier, skip: row.skip };
}

export async function loadWeights(db: Db, kind: TaskKind): Promise<PhaseWeight[]> {
  const rows = await db.select("fm_task_kind_weights", `select=*&kind=eq.${kind}`, weightRow);
  return rows.map(phaseWeight);
}

export function estimateFor(spec: TaskKindSpec, settings: Pick<PlanSettings, "quantity" | "scale">, weights: readonly PhaseWeight[]) {
  requireQuantityInRange(spec, settings.quantity);
  const estimate = estimateTask(spec, settings.quantity, weights, settings.scale ?? 1);
  const withoutActuals = weights.filter((weight) => weight.phaseKey !== "@actuals");
  // 工程ごとの丸めと上限があるので、合計を倍率で割り戻さずに見積もる。
  const beforeActuals = withoutActuals.length === weights.length ? estimate
    : estimateTask(spec, settings.quantity, withoutActuals, settings.scale ?? 1);
  return { ...estimate, beforeActualsMinutes: beforeActuals.totalMinutes };
}

/** 完了した歩の分数。工程に結び付くものは工程の key ごと、結び付かないものは unassigned に入れる。 */
export function doneMinutes(task: TaskWithSteps) {
  const keyById = new Map(task.fm_task_phases.map((phase) => [phase.id, phase.phase_key]));
  const byPhase = new Map<string, number>();
  let unassigned = 0;
  let total = 0;
  for (const step of task.fm_task_steps) {
    if (step.done_at === null) continue;
    total += step.minutes;
    const key = step.phase_id ? keyById.get(step.phase_id) : undefined;
    if (key === undefined) unassigned += step.minutes;
    else byPhase.set(key, (byPhase.get(key) ?? 0) + step.minutes);
  }
  return { total, byPhase, unassigned };
}

export function remainingSteps(task: TaskWithSteps, estimate: TaskEstimate, titles?: ReadonlyMap<string, readonly string[]>) {
  const done = doneMinutes(task);
  const known = new Set(estimate.phases.map((phase) => phase.key));
  const byPhase = new Map([...done.byPhase].filter(([key]) => known.has(key)));
  const orphaned = [...done.byPhase].reduce((sum, [key, minutes]) => sum + (known.has(key) ? 0 : minutes), 0);
  return { doneTotal: done.total, steps: planSteps(estimate, { byPhase, unassigned: done.unassigned + orphaned }, titles) };
}

/** 骨組み(工程と歩)を fm_replace_task_plan で保存する。完了した歩の合計が読んだときと変わっていれば conflict。 */
export async function savePlan(
  db: Db, task: TaskWithSteps, estimate: ReturnType<typeof estimateFor>, settings: PlanSettings, titles?: ReadonlyMap<string, readonly string[]>,
): Promise<SaveOutcome> {
  const { doneTotal, steps } = remainingSteps(task, estimate, titles);
  const result = await db.rpc("fm_replace_task_plan", {
    p_task_id: task.id,
    p_done_minutes: doneTotal,
    p_plan: {
      kind: estimate.kind,
      quantity: estimate.quantity,
      estimate_minutes: estimate.totalMinutes,
      estimate_before_actuals: estimate.beforeActualsMinutes,
      estimate_source: settings.source,
      estimate_scale: settings.scale,
      load: estimate.load,
      goal: settings.goal.slice(0, GOAL_CHARS),
      phases: estimate.phases.map((phase, position) => ({
        key: phase.key, title: phase.name, todo: phase.todo, minutes: phase.minutes,
        base_minutes: phase.baseMinutes, load: phase.load, position, skipped: phase.skipped,
      })),
      steps: steps.map((step) => ({ phase_key: step.phaseKey, title: step.title, minutes: step.minutes })),
    },
  }, replaceResult);
  if (result === null) return "missing";
  return "conflict" in result ? "conflict" : "saved";
}

export function isTaskKind(value: unknown): value is TaskKind {
  return TASK_KINDS.some((kind) => kind === value);
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** LLM の倍率を 0.5〜3 の 0.05 刻みに切る。数でなければ 1。 */
export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  const stepped = Math.round(clamp(scale, SCALE_RANGE.min, SCALE_RANGE.max) / SCALE_RANGE.step) * SCALE_RANGE.step;
  return Number(stepped.toFixed(2));
}

const STATED_GAP_MINUTES = 25;
const STATED_GAP_RATIO = 0.2;

/** 本人が口にした合計と表の見積もりが 25分以上かつ2割以上ずれているときだけ、その比を倍率として返す。 */
export function statedScale(statedMinutes: number | null, tableMinutes: number): number | null {
  if (statedMinutes === null || tableMinutes <= 0) return null;
  const gap = Math.abs(statedMinutes - tableMinutes);
  return gap >= STATED_GAP_MINUTES && gap >= tableMinutes * STATED_GAP_RATIO ? clampScale(statedMinutes / tableMinutes) : null;
}

/** LLM の量が類型の範囲に収まるときだけ使う。範囲外を最大に切ると、字数のような大きな量が別の量になるので、既定の量に任せる。 */
export function inRangeQuantity(spec: TaskKindSpec, quantity: number | null): number | null {
  if (quantity === null) return null;
  const rounded = Math.round(quantity);
  return rounded >= 1 && rounded <= spec.maxQuantity ? rounded : null;
}

/** 類型が決まっていないタスクの類型・量・倍率を LLM に決めさせる。分数は求めない。 */
export async function classifyTask(
  env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL">, task: TaskWithSteps, context: TaskContext,
) {
  const result = await askStructured(env, {
    name: "task_classify",
    schema: classification,
    timeoutMs: CLASSIFY_TIMEOUT_MS,
    system: [
      "あなたは学生や若手の仕事の段取りを手伝う。",
      "渡されたタスクを kinds のうちもっとも近い類型に分け、量(枚数・ページ数・問数など)と、基準に対する作業量の倍率 scale を決める。",
      "当てはまる類型が無いときは近い類型を選び、その差を scale で補正する。分数は決めない。",
      "memories は本人について覚えていること。タスクに関係するものがあれば、量や倍率の判断に使う。",
      "ゴールは、終わったかどうかを本人が確かめられる形(枚数、項目数、提出など)で書く。",
      NO_HEALTH_ADVICE,
    ].join("\n"),
    user: JSON.stringify({
      title: task.title,
      goal: task.goal,
      dueAt: task.due_at,
      category: context.category,
      memories: context.memories,
      kinds: TASK_KINDS.map((kind) => {
        const spec = taskKindSpec(kind);
        return { kind, label: spec.label, unit: spec.unit, defaultQuantity: spec.defaultQuantity, maxQuantity: spec.maxQuantity };
      }),
    }),
  });
  const spec = taskKindSpec(result.kind);
  return {
    kind: result.kind,
    quantity: inRangeQuantity(spec, result.quantity),
    scale: clampScale(result.scale),
    goal: result.goal.slice(0, GOAL_CHARS),
  };
}

/** 保存した骨組みの、まだ終わっていない歩に題名をつける。件数の過不足は planSteps が整える。 */
export async function suggestStepTitles(
  env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL">, task: TaskWithSteps, estimate: TaskEstimate, context: TaskContext,
) {
  const { steps } = remainingSteps(task, estimate);
  const result = await askStructured(env, {
    name: "task_step_titles",
    schema: stepTitles,
    timeoutMs: CLASSIFY_TIMEOUT_MS,
    system: [
      "あなたは学生や若手の仕事の段取りを手伝う。",
      "phases の各工程にある steps(分数の並び)の数だけ、その工程でやる具体的な一歩の題名を stepTitles に同じ順で書く。",
      "「関連する資料に目を通す」「情報を集める」「全体を見直す」のような、どのタスクにも当てはまる一般論の題名は書かない。何を、どれだけやるかが分かる題名にする。",
      "memories は本人について覚えていること。タスクに関係するものがあれば、その授業や研究の中身に触れた題名にする。",
      "最初の一歩は、すぐ始められる小さなものにする。",
      NO_HEALTH_ADVICE,
    ].join("\n"),
    user: JSON.stringify({
      title: task.title,
      goal: task.goal,
      dueAt: task.due_at,
      category: context.category,
      memories: context.memories,
      phases: estimate.phases.map((phase) => ({
        key: phase.key, name: phase.name, todo: phase.todo,
        steps: steps.filter((step) => step.phaseKey === phase.key).map((step) => step.minutes),
      })),
    }),
  });
  const known = new Set(estimate.phases.map((phase) => phase.key));
  const titles = new Map(result.phases.filter((phase) => known.has(phase.key)).map((phase) => [
    phase.key, phase.stepTitles.map((title) => Array.from(title.trim()).slice(0, TITLE_CHARS).join("")),
  ] as const));
  return { goal: result.goal.slice(0, GOAL_CHARS), titles };
}
