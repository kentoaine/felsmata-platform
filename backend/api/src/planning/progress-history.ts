import type { DayDecision, Outlook } from "@felsmata/rhythm";
import { z } from "zod";
import type { Db } from "../db";
import type { DayPlanInput } from "./day-plan";
import { MINUTE } from "./day-projection";

const stamp = z.iso.datetime({ offset: true });
const askedState = z.enum(["not_started", "in_progress", "blocked", "unknown"]);
const answer = z.enum(["done", "not_yet", "breakdown"]);
const asked = z.object({
  question_id: z.string(), plan_date: z.iso.date(), action_id: z.uuid().nullable(), asked_state: askedState,
  criterion: z.enum(["a", "b"]), answer: answer.nullable(), option_hash: z.string().nullable(), answered_at: stamp.nullable(),
  fm_task_nodes: z.object({ title: z.string(), done_at: stamp.nullable(), archived_at: stamp.nullable() }).nullable(),
});
const taskHistory = z.object({
  id: z.uuid(),
  fm_day_outlooks: z.object({
    outlook: z.enum(["ok", "tight", "short", "overdue", "unknown"]), offered_question: z.string().nullable(),
  }).array(),
  fm_progress_questions: asked.array(),
});
const placement = z.object({
  step_id: z.uuid(), plan_date: z.iso.date(), placed_at: stamp, first_placed_at: stamp, planned_minutes: z.int().positive(),
  outcome: z.enum(["pending", "missed", "dropped", "done"]),
});

export type ProgressAnswer = z.infer<typeof answer>;
export type ProgressState = z.infer<typeof askedState> | "done";
export interface ActionProgress { taskId: string; actionId: string; state: ProgressState }
export type PreviousOutlook = { outlook: Outlook["outlook"]; offered_question?: string | null };
export type ProgressRecord = z.infer<typeof asked> & { taskId: string };
export interface ProgressHistory {
  asked: ProgressRecord[];
  placements: ReadonlyMap<string, { dates: Set<string>; elapsed: boolean }>;
}

export async function loadPlanHistory(db: Db, date: string, now: number) {
  const signal = AbortSignal.timeout(2500);
  const [tasks, rows] = await Promise.all([
    db.selectAll("fm_tasks", "select=id,fm_day_outlooks(outlook,offered_question),"
      + "fm_progress_questions(question_id,plan_date,action_id,asked_state,criterion,answer,option_hash,answered_at,"
      + "fm_task_nodes(title,done_at,archived_at))&or=(status.eq.open,fm_progress_questions.not.is.null)&order=id.asc",
    taskHistory, signal),
    db.selectAll("fm_placements", "select=step_id,plan_date,placed_at,first_placed_at,planned_minutes,outcome,fm_tasks!inner(status)"
      + "&fm_tasks.status=eq.open&step_id=not.is.null&outcome=in.(pending,missed)&plan_date=lte." + date
      + "&order=plan_date.desc,id.asc", placement, signal),
  ]);
  const previous = new Map<string, PreviousOutlook>();
  const questions: ProgressRecord[] = [];
  for (const task of tasks) {
    if (task.fm_day_outlooks[0]) previous.set(task.id, task.fm_day_outlooks[0]);
    for (const q of task.fm_progress_questions) if (q.plan_date <= date) questions.push({ ...q, taskId: task.id });
  }
  questions.sort((a, b) => b.plan_date.localeCompare(a.plan_date));
  const placements = new Map<string, { dates: Set<string>; elapsed: boolean }>();
  for (const row of rows) {
    if (row.plan_date > date || row.outcome === "dropped" || row.outcome === "done") continue;
    const stored = placements.get(row.step_id) ?? { dates: new Set<string>(), elapsed: false };
    stored.dates.add(row.plan_date);
    const start = Math.min(Date.parse(row.placed_at), Date.parse(row.first_placed_at));
    if (start + row.planned_minutes * MINUTE <= now) stored.elapsed = true;
    placements.set(row.step_id, stored);
  }
  return { previous, progress: { asked: questions, placements } };
}

export function actionProgress(input: DayPlanInput, decision: DayDecision) {
  const history = input.questions?.progress;
  const blocked = new Set(decision.held.filter(row => row.why === "waits_previous" || row.why === "needs_breakdown")
    .map(row => row.actionId));
  const suggestions = new Map(decision.breakdownSuggestions?.map(s => [s.actionId, s]));
  const actions: ActionProgress[] = [];
  for (const task of input.tasks) {
    if (task.status !== "open" || task.completed_at) continue;
    const nodes = task.fm_task_nodes?.filter(node => node.is_action) ?? task.fm_task_steps;
    for (const node of nodes) {
      const actionId = node.id;
      const started = ("progress_percent" in node && !!node.progress_percent) || input.habit?.startedActions?.has(actionId);
      const state = node.done_at ? "done" : started ? "in_progress" : blocked.has(actionId) ? "blocked"
        : input.habit?.historyUnavailable || history?.placements.get(actionId)?.elapsed ? "unknown" : "not_started";
      actions.push({ taskId: task.id, actionId, state });
      const last = history?.asked.find(q => q.action_id === actionId);
      if (last?.answer === "breakdown" && last.asked_state === state) suggestions.set(actionId, { taskId: task.id, actionId });
    }
  }
  if (suggestions.size) decision.breakdownSuggestions = [...suggestions.values()];
  return actions;
}

export function latestProgress(history?: ProgressHistory) {
  const q = history?.asked.find(row => row.answer);
  const action = q?.fm_task_nodes;
  if (!q?.answer || !q.answered_at || !action || action.archived_at || (q.answer === "done") !== !!action.done_at) return;
  return { taskId: q.taskId, title: action.title, answer: q.answer, at: q.answered_at };
}
