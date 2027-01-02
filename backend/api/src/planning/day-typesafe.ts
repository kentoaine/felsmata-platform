import type { DayDecision, EngineInput } from "@felsmata/rhythm";
import { z } from "zod";
import { AI_CONSENT_VERSION, grantedAIVersion } from "../ai/ai-consent";
import { askChoice } from "../ai/jev";
import type { Env } from "../env";
import { withinDeadline } from "../http";
import { titleSimilarity } from "../tasks/decomposition-context";
import type { DayPlanInput } from "./day-plan";

export type DayTypesafeEnv = Pick<Env, "DAY_TYPESAFE_ENABLED" | "TYPESAFE_API_KEY" | "JEV_MODEL">;
const CONFIRM_THRESHOLD = 0.9;
const count = z.int().nonnegative();
const state = z.strictObject({
  tasks: count, focusBlocks: count, tightDeadlines: count, startConflicts: count,
  pair: z.strictObject({
    actions: z.tuple([count, count]), commonActions: count,
    deadlines: z.enum(["same", "different", "unknown"]), agreedStarts: count,
  }).optional(),
});

// 候補を仮案の中の1組に絞る。題名が重ならない言い換えも、工程や締切から拾う。
// Dice は候補抽出にだけ使い、題名・時刻・ID は送らない。
function candidate(input: DayPlanInput, engine: EngineInput, decision: DayDecision) {
  const placed = new Set(decision.blocks.map(b => b.taskId));
  const rows = new Map(input.tasks.map(t => [t.id, t]));
  const work = engine.tasks.filter(t => placed.has(t.id)).slice(0, 40).map(task => ({
    task, row: rows.get(task.id), titles: new Set(task.actions.map(a => a.title.trim()).filter(Boolean)),
  }));
  let best: z.infer<typeof state>["pair"];
  let rank = 0;
  for (const [index, a] of work.entries()) {
    for (const b of work.slice(index + 1)) {
      if (!a.row || !b.row) continue;
      const commonActions = [...a.titles].filter(title => b.titles.has(title)).length;
      const sameDeadline = a.task.dueAt !== null && a.task.dueAt === b.task.dueAt;
      const dice = titleSimilarity(a.row.title, b.row.title);
      if (dice < 0.35 && !commonActions && !sameDeadline) continue;
      const score = dice + Number(sameDeadline) + Number(commonActions > 0);
      if (score <= rank) continue;
      rank = score;
      best = {
        actions: [a.task.actions.length, b.task.actions.length], commonActions,
        deadlines: a.task.dueAt === null || b.task.dueAt === null ? "unknown" : sameDeadline ? "same" : "different",
        agreedStarts: Number(!!a.row.planned_at) + Number(!!b.row.planned_at),
      };
    }
  }
  return best;
}

export async function checkDayProbabilities(
  env: DayTypesafeEnv, input: DayPlanInput, engine: EngineInput, decision: DayDecision, hasQuestion = false,
) {
  if (env.DAY_TYPESAFE_ENABLED !== "true" || !env.TYPESAFE_API_KEY?.trim()
    || grantedAIVersion(input.profile) !== AI_CONSENT_VERSION) return;
  const pair = candidate(input, engine, decision);
  const tightDeadlines = decision.outlooks.filter(o => o.outlook !== "ok" && o.outlook !== "unknown").length;
  const startConflicts = decision.conflicts.length;
  const questions = {
    ...(pair && { sameWork: {
      instructions: "候補の2件が同じ作業である確率を見積もる。工程数や締切の一致だけで同一とは決めない。",
      criteria: { yes: "同一の可能性が高い", no: "別件または根拠不足" },
    } }),
    ...((tightDeadlines || startConflicts) && { dayMode: {
      instructions: "締切や開始の衝突から、今日の進め方を調整する必要があるか。",
      criteria: { yes: "余裕を確保する", no: "通常の進め方" },
    } }),
    ...(hasQuestion && { intervene: {
      instructions: "すでに確認候補がある。案の詰まり具合から今の確認が必要か。",
      criteria: { yes: "今確認する", no: "後でよい" },
    } }),
  };
  if (!Object.keys(questions).length) return { calls: 0 };
  let calls = 0;
  let probabilities: Record<string, Record<string, number>> = {};
  await withinDeadline(1500, () => askChoice(env, {
    state, questions, timeoutMs: 1200,
    onRequest: () => { calls++; },
    onProbabilities: values => { probabilities = values; },
  }, () => ({
    tasks: engine.tasks.length, focusBlocks: decision.blocks.length, tightDeadlines, startConflicts, pair,
  })));
  const sameWork = probabilities.sameWork?.yes;
  // 閾値以上も本人への確認候補まで。タスク・配置・連絡には反映しない。
  const gate = sameWork !== undefined && sameWork >= CONFIRM_THRESHOLD ? "confirm" : "candidate";
  return {
    calls, sameWork, gate: pair ? gate : undefined,
    dayMode: probabilities.dayMode?.yes, intervene: probabilities.intervene?.yes,
  } as const;
}
