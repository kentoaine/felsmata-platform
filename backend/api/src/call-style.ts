import { localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { z } from "zod";
import type { CallContextInput } from "./call-context";
import { NUDGE_AFTER_MS, NUDGE_EARLY_START_MS, startedAsAgreed } from "./call-rules";
import type { Db } from "./db";
import { RISK_LEVELS } from "./deadline-risk";
import type { Env } from "./env";
import { askChoice, rateBand } from "./jev";
import { hasAIConsent } from "./routes/profile";

const countBand = z.enum(["0", "1-3", "4-7", "8+"]);
const styleState = z.strictObject({
  kind: z.enum(["morning", "evening", "checkin", "nudge"]),
  period: z.enum(["morning", "afternoon", "evening", "night"]),
  open_tasks: countBand,
  due_48h: z.enum(["0", "1", "2+"]),
  deadline_risk: z.enum(RISK_LEVELS),
  focus_blocks: countBand,
  agreed_today: z.enum(["yes", "no"]),
  on_time_7d: z.enum(["rarely", "sometimes", "usually", "unknown"]),
  plan_load: z.enum(["sparse", "moderate", "full", "unknown"]),
});

const styleQuestion = {
  name: "style",
  state: styleState,
  instructions: "予定とタスクの確認をどう進めるか。朝は順に確認し、詰まっている場合は数を絞る。behind（枠が不足）や tight（余白が少ない）では締切のある一歩を優先する。unknown は判断材料にしない。",
  criteria: {
    confirm_all: "予定とタスクを確かめ、配置の案を順に相談する。",
    one_only: "短く話し、次の1つだけ決める。",
    reduce: "進める数を減らす提案から入る。",
  },
};
export type CallStyle = keyof typeof styleQuestion.criteria;

const HOUR = 3_600_000;
const timestamp = z.iso.datetime({ offset: true });
const historyRow = z.object({
  planned_at: timestamp, fm_focus_sessions: z.array(z.object({ started_at: timestamp })),
});

async function startRate(db: Db, now: number, signal: AbortSignal) {
  const from = now - 7 * 24 * HOUR;
  const rows = await db.select("fm_tasks", "select=planned_at,fm_focus_sessions(started_at)"
    + `&planned_at=gte.${new Date(from).toISOString()}&planned_at=lte.${new Date(now - NUDGE_AFTER_MS).toISOString()}`
    + `&fm_focus_sessions.started_at=gte.${new Date(from - NUDGE_EARLY_START_MS).toISOString()}`, historyRow, signal);
  if (!rows.some((row) => row.fm_focus_sessions.length)) return "unknown";
  const onTime = rows.filter((row) => {
    const start = Date.parse(row.planned_at);
    return row.fm_focus_sessions.some(({ started_at }) => startedAsAgreed(start, Date.parse(started_at)));
  }).length;
  return rateBand(onTime / rows.length);
}

function count(n: number) {
  return n === 0 ? "0" : n <= 3 ? "1-3" : n <= 7 ? "4-7" : "8+";
}

export async function chooseCallStyle(
  db: Db, env: Env, { kind, profile, now, tasks, plan, deadlineRisks }: Pick<CallContextInput, "kind" | "profile" | "now" | "tasks" | "plan" | "deadlineRisks">,
): Promise<CallStyle | undefined> {
  if (kind === "manual") return;
  if (kind === "nudge") return "one_only";
  if (plan.level === "low" || plan.pacing.eased) return "reduce";
  const fallback = kind === "morning" ? "confirm_all" : kind === "checkin" ? "one_only" : undefined;
  if (!hasAIConsent(profile)) return fallback;
  const choice = await askChoice(env, styleQuestion, async (signal): Promise<z.infer<typeof styleState>> => {
    const at = Date.parse(now);
    const hour = localMinuteOfDay(at, env.TIME_ZONE) / 60;
    const due = tasks.filter((task) => {
      const remaining = task.due_at ? Date.parse(task.due_at) - at : NaN;
      return remaining >= 0 && remaining <= 48 * HOUR;
    }).length;
    const focus = plan.blocks.filter((block) => block.kind === "focus").length;
    const load = focus / plan.pacing.maxFocusBlocks;
    return {
      kind,
      period: hour < 5 || hour >= 22 ? "night" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening",
      open_tasks: count(tasks.length),
      due_48h: due === 0 ? "0" : due === 1 ? "1" : "2+",
      deadline_risk: RISK_LEVELS.find(level => deadlineRisks?.some(r => r.level === level)) ?? "unknown",
      focus_blocks: count(focus),
      agreed_today: tasks.some((t) => t.planned_at && localDate(Date.parse(t.planned_at), env.TIME_ZONE) === plan.date) ? "yes" : "no",
      on_time_7d: await startRate(db, at, signal).catch(() => "unknown" as const),
      plan_load: !Number.isFinite(load) ? "unknown" : load < 0.5 ? "sparse" : load < 0.8 ? "moderate" : "full",
    };
  });
  return choice ?? fallback;
}
