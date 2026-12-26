import { STEP_MINUTES } from "./condition-placement.js";
import type { TaskLoad } from "./task-estimates.js";

/** 1 軽い / 2 ふつう / 3 重い。 */
export type Demand = 1 | 2 | 3;

export const ESTIMATE_SOURCES = ["stated", "observed", "table", "llm", "default"] as const;
export type EstimateSource = typeof ESTIMATE_SOURCES[number];

export const AI_ASSISTS = ["none", "prep"] as const;
export type AiAssist = typeof AI_ASSISTS[number];

export const ACTION_PLACES = ["home", "work", "away"] as const;
export type ActionPlace = typeof ACTION_PLACES[number];

export interface ActionDemand { cognitive: Demand; physical: Demand; emotional: Demand }

/** 行動1個の大きさ。頭と体の負荷を別々に数え、emotional は始めにくさを表す。 */
export interface ActionWork {
  id: string;
  taskId: string;
  goalId: string | null;
  /** 省略時は木で先にある行動を待つ。空配列なら独立して始められる。 */
  after?: string[];
  skippable: boolean;
  needs?: string[];
  title: string;
  order: number;
  /** かかる分数の中央値。 */
  minutes: number;
  /** 分数を最初に付けた出どころ。実績で補正しても変えない。 */
  minutesSource: EstimateSource;
  demand: ActionDemand;
  /** 途中で区切って続きから再開できるか。 */
  splittable: boolean;
  /** AI に下準備を任せられるか。 */
  aiAssist: AiAssist;
  /** その場所でしかできない行動だけに付く。 */
  place: ActionPlace | null;
}

export const ACTION_MINUTES = { min: 5, max: 180, default: STEP_MINUTES } as const;
const PHASE_TOLERANCE = 0.3;
const LOAD_LEVEL: Record<TaskLoad, Demand> = { light: 1, normal: 2, heavy: 3 };

export function actionMinutes(minutes: number): number {
  return Math.min(ACTION_MINUTES.max, Math.max(ACTION_MINUTES.min, Math.round(minutes)));
}

/** 段階が1つしか分からないときの3軸。体と気持ちの負荷は、根拠なしに重いとはしない。 */
export function demandForLoad(load: TaskLoad): ActionDemand {
  const cognitive = LOAD_LEVEL[load];
  const other = cognitive === 1 ? 1 : 2;
  return { cognitive, physical: other, emotional: other };
}

/**
 * 工程の分数を、完了したものも含む全部の行動へ比を保って一度だけ配る。
 * 分数がすべて分かり、合計が工程の分数の3割以内なら配り直さず null を返す。
 */
export function fitToPhase(minutes: readonly (number | null)[], phaseMinutes: number): number[] | null {
  const weights = minutes.map(value => value ?? ACTION_MINUTES.default);
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!minutes.includes(null) && Math.abs(total - phaseMinutes) <= phaseMinutes * PHASE_TOLERANCE) return null;
  return weights.map(value => actionMinutes(value * phaseMinutes / total));
}
