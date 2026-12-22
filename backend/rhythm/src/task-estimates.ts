export type TaskLoad = "light" | "normal" | "heavy";

export function isHeavyLoad(load: TaskLoad | number | undefined): boolean {
  return typeof load === "number" ? load >= 4 : load === "heavy";
}

/** An estimate of the work described by a task, independent of health and duration. */
export function cognitiveLoad(title: string, reported?: number | null) {
  if (typeof reported === "number" && Number.isInteger(reported) && reported >= 1 && reported <= 5)
    return { rating: reported, source: "reported" as const };
  const rating = /分析|設計|執筆|論証|考察|比較検討|立案|証明|analy[sz]e|design|research/iu.test(title) ? 4
    : /転送|印刷|提出|郵送|予約|コピー|買い物|print|forward|submit/iu.test(title) ? 2 : 3;
  return { rating, source: "estimated" as const };
}

export interface EffortSample { kind: string; estimatedMinutes: number; actualMinutes: number }

const PRIOR_SAMPLES = 3;
const RATIO_LIMITS = { min: 0.5, max: 2 } as const;

/** 種類ごとの実績÷見積もり。見積もりどおりの3件を初めから持つものとして平均し、1件目から少しずつ動かす。 */
export function effortRatios(samples: readonly EffortSample[]): Map<string, number> {
  const ratios = new Map<string, number[]>();
  for (const { kind, estimatedMinutes, actualMinutes } of samples) {
    if (!(estimatedMinutes > 0) || !(actualMinutes > 0)) continue;
    const ratio = Math.min(RATIO_LIMITS.max, Math.max(RATIO_LIMITS.min, actualMinutes / estimatedMinutes));
    ratios.set(kind, [...ratios.get(kind) ?? [], ratio]);
  }
  return new Map([...ratios].map(([kind, values]) =>
    [kind, (PRIOR_SAMPLES + values.reduce((sum, value) => sum + value, 0)) / (PRIOR_SAMPLES + values.length)]));
}
