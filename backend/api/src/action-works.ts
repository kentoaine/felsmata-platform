import {
  ACTION_MINUTES, actionMinutes, demandForLoad, effortRatios, estimateTask, fitToPhase, needOf, taskKindSpec,
  type ActionWork, type Demand, type EffortSample, type PhaseWeight, type TaskLoad,
} from "@felsmata/rhythm";
import { z } from "zod";
import type { Db } from "./db";
import type { NodeRow, PlanningTask, TaskRow } from "./models";
import { stepLoad, taskActions } from "./task-actions";
import { writtenQuantity } from "./task-kind-text";
import { inRangeQuantity, isTaskKind } from "./task-plan";

export const loadFor: Record<Demand, TaskLoad> = { 1: "light", 2: "normal", 3: "heavy" };
const REVIEW_SHARE: Record<Demand, number> = { 1: 1 / 4, 2: 1 / 3, 3: 1 / 2 };
const RECENT_ACTIONS = 6;
const MIN_COMPARABLE = 3;
const MAX_SIZE_RATIO = 1.5;

/** 工程の key ごとの分数と負荷。省いた工程は含まない。 */
export type PhaseEstimates = ReadonlyMap<string, { minutes: number; load: TaskLoad }>;
type SizedNode = Pick<NodeRow, "id" | "parent_id" | "phase_key" | "is_action" | "minutes">;

/** 量が決まっていなければ題名と完了の基準に書かれた量を、それも無ければ種類の既定の量を使う。 */
export function phaseEstimates(
  { kind, quantity, title, goal }: Pick<TaskRow, "kind" | "quantity" | "title" | "goal">, weights: readonly PhaseWeight[] = [],
): PhaseEstimates {
  if (!isTaskKind(kind)) return new Map();
  const spec = taskKindSpec(kind);
  const amount = inRangeQuantity(spec, quantity ?? null) ?? writtenQuantity(kind, `${title}\n${goal}`);
  return new Map(estimateTask(spec, amount, weights).phases.filter(phase => !phase.skipped)
    .map(({ key, minutes, load }) => [key, { minutes, load }]));
}

/** 行動ごとの、いちばん近い上のゴールが持つ工程。 */
export function actionPhases(nodes: readonly Omit<SizedNode, "minutes">[]) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const phases = new Map<string, string>();
  for (const action of nodes) {
    if (!action.is_action) continue;
    let parent = action.parent_id ? byId.get(action.parent_id) : undefined;
    while (parent && parent.phase_key === null) parent = parent.parent_id ? byId.get(parent.parent_id) : undefined;
    if (parent?.phase_key) phases.set(action.id, parent.phase_key);
  }
  return phases;
}

/** 工程の分数を、終えた行動も含めた木の全部の行動へ配る。配り直した工程の行動だけを ID で返す。 */
export function minutesFromPhases(nodes: readonly SizedNode[], estimates: PhaseEstimates): Map<string, number> {
  const phases = actionPhases(nodes);
  const shared = new Map<string, number>();
  for (const [key, { minutes }] of estimates) {
    const actions = nodes.filter(node => phases.get(node.id) === key);
    fitToPhase(actions.map(node => node.minutes), minutes)?.forEach((value, index) => {
      const action = actions[index];
      if (action) shared.set(action.id, value);
    });
  }
  return shared;
}

function personalEstimate(source: ActionWork["minutesSource"]) {
  return source === "stated" || source === "observed";
}

class RecentEffort extends Map<string, number> {
  readonly #recent: ReadonlyMap<string, EffortSample[]>;

  constructor(recent: ReadonlyMap<string, EffortSample[]>) {
    super(effortRatios([...recent.values()].flat()));
    this.#recent = recent;
  }

  comparable(kind: string, minutes: number) {
    const samples = this.#recent.get(kind)?.filter(({ estimatedMinutes }) =>
      estimatedMinutes <= minutes * MAX_SIZE_RATIO && minutes <= estimatedMinutes * MAX_SIZE_RATIO);
    if (!samples || samples.length < MIN_COMPARABLE) return;
    return effortRatios(samples).get(kind);
  }
}

function effortRatio(ratios: ReadonlyMap<string, number>, kind: PlanningTask["kind"], minutes: number, source: ActionWork["minutesSource"]) {
  if (!kind || personalEstimate(source)) return 1;
  const nearby = ratios instanceof RecentEffort && source !== "default" ? ratios.comparable(kind, minutes) : undefined;
  return nearby ?? ratios.get(kind) ?? 1;
}

export function reviewAfterPreparation(task: PlanningTask, action: ActionWork): ActionWork {
  const fixedStart = action.order === 0 && !!task.planned_at;
  const keepMinutes = fixedStart || action.aiAssist !== "prep" || personalEstimate(action.minutesSource);
  const minutes = keepMinutes ? action.minutes : actionMinutes(Math.ceil(action.minutes * REVIEW_SHARE[needOf(action)]));
  return { ...action, minutes, aiAssist: "none" };
}

/** 終えていない行動を木の順番で返す。大きさの無い行動は、工程表、タスクの負荷、既定の順に補う。 */
export function actionWorks(task: PlanningTask, ratios: ReadonlyMap<string, number>, canPrepare = false): ActionWork[] {
  const nodes = task.fm_task_nodes ?? [];
  const byId = new Map(nodes.map(node => [node.id, node]));
  const estimates = phaseEstimates(task);
  const phases = actionPhases(nodes);
  const shared = minutesFromPhases(nodes, estimates);
  const sizeOf = (id: string): Pick<ActionWork, "minutes" | "minutesSource"> => {
    const node = byId.get(id);
    if (node && node.minutes !== null && node.minutes_source !== null) return { minutes: node.minutes, minutesSource: node.minutes_source };
    const minutes = shared.get(id);
    return minutes === undefined ? { minutes: ACTION_MINUTES.default, minutesSource: "default" } : { minutes, minutesSource: "table" };
  };
  return taskActions(task).map((action, order) => {
    const node = byId.get(action.id);
    const { minutes, minutesSource } = sizeOf(action.id);
    const ratio = effortRatio(ratios, task.kind, minutes, minutesSource);
    const usual = demandForLoad(estimates.get(phases.get(action.id) ?? "")?.load ?? stepLoad(task, action));
    const work: ActionWork = {
      id: action.id, taskId: task.id, title: action.title, order, minutes: actionMinutes(minutes * ratio), minutesSource,
      goalId: node?.parent_id ?? null, skippable: false,
      demand: {
        cognitive: node?.demand_cognitive ?? usual.cognitive,
        physical: node?.demand_physical ?? usual.physical,
        emotional: node?.demand_emotional ?? usual.emotional,
      },
      splittable: node?.splittable ?? true, aiAssist: node?.ai_assist ?? "none", place: node?.place ?? null,
    };
    const progress = node?.progress_percent ?? 0;
    if (progress > 0) {
      // 本人の申告は行動全体に対する割合。下準備の到着や前回の配分で二重に差し引かない。
      return { ...work, minutes: actionMinutes(Math.ceil(work.minutes * (100 - progress) / 100)), aiAssist: "none" };
    }
    const prepared = task.fm_task_preparations?.some(p => p.node_id === action.id);
    if (prepared && node?.prep_requested) return reviewAfterPreparation(task, work);
    if (prepared || (node?.prep_requested && canPrepare)) work.aiAssist = "none";
    return work;
  });
}

const actionActual = z.object({ task_kind: z.string(), estimated_minutes: z.number(), actual_seconds: z.number() });

/** 種類ごとの、見積もりに対する実績の倍率。 */
export async function loadEffortRatios(db: Db, signal?: AbortSignal): Promise<Map<string, number>> {
  const newestFirst = await db.rpc("fm_action_actuals", {}, actionActual.array(), signal);
  const groups = new Map<string, EffortSample[]>();
  for (const { task_kind: kind, estimated_minutes: estimatedMinutes, actual_seconds } of newestFirst) {
    if (estimatedMinutes <= 0 || actual_seconds < 60) continue;
    const recent = groups.get(kind) ?? [];
    if (recent.length >= RECENT_ACTIONS) continue;
    recent.push({ kind, estimatedMinutes, actualMinutes: actual_seconds / 60 });
    groups.set(kind, recent);
  }
  return new RecentEffort(groups);
}
