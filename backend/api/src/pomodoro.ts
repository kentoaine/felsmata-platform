import { BREAK_MINUTES, STEP_MINUTES, type ConditionLevel } from "./models";

export interface FreeWindow {
  start: number;
  end: number;
}

export interface PendingStep {
  taskId: string;
  stepId: string;
  taskTitle: string;
  stepTitle: string;
  minutes: number;
  load: "light" | "normal" | "heavy";
  dueAt: number | null;
  /** 今日この作業に使ってよい分数。締切からの逆算で決まる。 */
  todayBudgetMinutes: number;
}

export interface Block {
  kind: "focus" | "break";
  start: number;
  end: number;
  taskId?: string;
  stepId?: string;
  title: string;
}

interface Pacing {
  breakMinutes: number;
  /** この回数ごとに長い休憩を入れる。 */
  longBreakEvery: number;
  longBreakMinutes: number;
  maxFocusBlocks: number;
  heavyAllowed: boolean;
}

const MINUTE = 60_000;
const LOAD_ORDER = { light: 0, normal: 1, heavy: 2 } as const;

/** 余裕の段階ごとの配分。寝不足の日は休憩を長く、重い作業を後ろへ、総量を減らす。 */
export function pacingFor(level: ConditionLevel): Pacing {
  switch (level) {
    case "low":
      return { breakMinutes: 10, longBreakEvery: 2, longBreakMinutes: 20, maxFocusBlocks: 6, heavyAllowed: false };
    case "steady":
      return { breakMinutes: BREAK_MINUTES, longBreakEvery: 4, longBreakMinutes: 15, maxFocusBlocks: 10, heavyAllowed: true };
    case "good":
      return { breakMinutes: BREAK_MINUTES, longBreakEvery: 4, longBreakMinutes: 15, maxFocusBlocks: 12, heavyAllowed: true };
  }
}

function ordered(steps: PendingStep[], level: ConditionLevel, now: number): PendingStep[] {
  const urgent = (step: PendingStep) => step.dueAt !== null && step.dueAt - now < 36 * 60 * MINUTE;
  return [...steps].sort((a, b) => {
    if (urgent(a) !== urgent(b)) return urgent(a) ? -1 : 1;
    if (level === "low" && a.load !== b.load) return LOAD_ORDER[a.load] - LOAD_ORDER[b.load];
    return (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity);
  });
}

/**
 * 空き時間に 25 分の集中と休憩を並べる。現在時刻も乱数も使わず、同じ入力には同じ結果を返す。
 * 締切が 36 時間以内の作業は、余裕が少ない日でも外さない。
 */
export function placeBlocks(input: {
  now: number;
  windows: FreeWindow[];
  steps: PendingStep[];
  level: ConditionLevel;
}): Block[] {
  const pacing = pacingFor(input.level);
  const queue = ordered(input.steps, input.level, input.now).filter((step) => {
    const urgent = step.dueAt !== null && step.dueAt - input.now < 36 * 60 * MINUTE;
    return urgent || pacing.heavyAllowed || step.load !== "heavy";
  });
  const spent = new Map<string, number>();
  const blocks: Block[] = [];
  let focusCount = 0;

  for (const window of [...input.windows].sort((a, b) => a.start - b.start)) {
    let cursor = Math.max(window.start, input.now);
    while (focusCount < pacing.maxFocusBlocks) {
      const index = queue.findIndex((step) =>
        (spent.get(step.taskId) ?? 0) + step.minutes <= step.todayBudgetMinutes
        && cursor + step.minutes * MINUTE <= window.end);
      const step = queue[index];
      if (!step) break;
      queue.splice(index, 1);
      const end = cursor + step.minutes * MINUTE;
      blocks.push({ kind: "focus", start: cursor, end, taskId: step.taskId, stepId: step.stepId, title: step.stepTitle || step.taskTitle });
      spent.set(step.taskId, (spent.get(step.taskId) ?? 0) + step.minutes);
      focusCount += 1;
      const rest = focusCount % pacing.longBreakEvery === 0 ? pacing.longBreakMinutes : pacing.breakMinutes;
      const restEnd = Math.min(end + rest * MINUTE, window.end);
      if (restEnd > end) blocks.push({ kind: "break", start: end, end: restEnd, title: "休憩" });
      cursor = restEnd;
    }
  }
  return blocks;
}

/** 見積もりの分数を 25 分以下の一歩に割る。端数は最後の一歩に入れる。 */
export function splitMinutes(totalMinutes: number): number[] {
  const total = Math.max(5, Math.round(totalMinutes));
  const full = Math.floor(total / STEP_MINUTES);
  const rest = total - full * STEP_MINUTES;
  const parts = Array.from({ length: full }, () => STEP_MINUTES);
  if (rest >= 5) parts.push(rest);
  else if (rest > 0 && parts.length === 0) parts.push(5);
  return parts;
}
