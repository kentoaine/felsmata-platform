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

export interface EffortSample { estimatedMinutes: number; actualMinutes: number }

/** Median of actual/original ratios across at least three completed personal tasks. */
export function personalizedEstimate(
  estimatedMinutes: number | null | undefined, history: readonly EffortSample[], override?: number | null,
): number | undefined {
  if (typeof override === "number" && Number.isInteger(override) && override >= 1 && override <= 1440) return override;
  if (typeof estimatedMinutes !== "number" || !Number.isInteger(estimatedMinutes) || estimatedMinutes <= 0) return undefined;
  const ratios = history.filter(s => Number.isInteger(s.estimatedMinutes) && s.estimatedMinutes > 0
    && Number.isInteger(s.actualMinutes) && s.actualMinutes > 0)
    .map(s => s.actualMinutes / s.estimatedMinutes).sort((a, b) => a - b);
  if (ratios.length < 3) return undefined;
  const lower = ratios[Math.floor((ratios.length - 1) / 2)], upper = ratios[Math.floor(ratios.length / 2)];
  if (lower === undefined || upper === undefined) return undefined;
  return Math.min(1440, Math.max(1, Math.round(estimatedMinutes * (lower + upper) / 2)));
}
