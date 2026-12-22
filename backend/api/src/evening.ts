import { STEP_MINUTES, PLAN_DAY_START_MINUTE, atLocal, delayedTaskProposals, planDateFor } from "@felsmata/rhythm";
import { z } from "zod";
import { taskActions } from "./task-actions";
import type { Db } from "./db";
import type { PlanningTask } from "./models";

const timestamp = z.iso.datetime({ offset: true });
const history = z.object({
  id: z.uuid(),
  fm_placements: z.array(z.object({ step_id: z.uuid().nullable(), placed_at: timestamp, agreed: z.boolean(), planned_minutes: z.int().positive().optional() })),
  fm_focus_sessions: z.array(z.object({
    step_id: z.uuid().nullable(), started_at: timestamp, ended_at: timestamp.nullable(), completed: z.boolean(), end_reason: z.string().nullable().optional(),
  })),
});
type History = z.infer<typeof history>;

export async function historyBeforeReplanning(db: Db, now: string, timeZone: string) {
  const date = planDateFor(now, timeZone);
  const from = new Date(atLocal(date, PLAN_DAY_START_MINUTE, timeZone)).toISOString();
  const until = new Date(now).toISOString();
  const query = "select=id,fm_placements(step_id,placed_at,agreed,planned_minutes),fm_focus_sessions(step_id,started_at,ended_at,completed,end_reason)"
    + `&status=eq.open&fm_placements.plan_date=eq.${date}&fm_placements.agreed=eq.true&fm_placements.outcome=eq.pending&fm_placements.placed_at=lt.${until}`
    + `&fm_focus_sessions.started_at=gte.${from}&fm_focus_sessions.started_at=lte.${until}&order=id.asc`;
  return db.select("fm_tasks", query, history, AbortSignal.timeout(2500)).catch(() => []);
}

function unfinished(task: PlanningTask, row: History, now: string) {
  const at = Date.parse(now);
  const actions = taskActions(task);
  const first = actions[0];
  if (!first) return;
  const steps = new Map(actions.map(step => [step.id, step]));
  const sessions = row.fm_focus_sessions.filter(s => s.end_reason !== "abandoned" && Date.parse(s.started_at) <= at)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const latest = sessions[0];
  if (latest && (!latest.ended_at || Date.parse(latest.ended_at) > at)) return;
  const started = new Set<string>();
  for (const session of sessions) {
    if (session.step_id === null && session !== latest) break;
    if (session.step_id && started.has(session.step_id)) continue;
    if (session.ended_at && !session.completed && session.end_reason !== "timer_done" && Date.parse(session.ended_at) <= at
      && Date.parse(session.ended_at) > Date.parse(session.started_at) && (!session.step_id || steps.has(session.step_id))) {
      return { stopped: true, time: Date.parse(session.ended_at), remainingActions: actions.length, nextAction: first.title };
    }
    if (!session.step_id) break;
    started.add(session.step_id);
  }
  const missed = row.fm_placements.filter(p => p.agreed && p.step_id && steps.has(p.step_id) && Date.parse(p.placed_at) < at
    && !sessions.some(s => !s.step_id || s.step_id === p.step_id))
    .sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at) || String(a.step_id).localeCompare(String(b.step_id), "en"))[0];
  const step = missed?.step_id && steps.get(missed.step_id);
  if (!missed || !step) return;
  const time = Date.parse(missed.placed_at);
  const [proposal] = delayedTaskProposals([{
    id: task.id, title: task.title, status: "open", remainingActions: actions.length, firstStep: first.title,
  }], now, [{ taskId: task.id, start: missed.placed_at, end: new Date(time + (missed.planned_minutes ?? STEP_MINUTES) * 60_000).toISOString() }]);
  return { stopped: false, time, remainingActions: actions.length, nextAction: proposal?.nextAction ?? first.title, suggestBreakdown: proposal?.suggestBreakdown };
}

export function eveningCandidates(tasks: PlanningTask[], rows: History[], now: string) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return tasks.flatMap(task => {
    const row = byId.get(task.id);
    if (!row || task.status !== "open" || task.completed_at || (task.planned_at && Date.parse(task.planned_at) >= Date.parse(now))) return [];
    const work = unfinished(task, row, now);
    return work ? [{ id: task.id, title: task.title, due: task.due_at ? Date.parse(task.due_at) : Infinity, ...work }] : [];
  }).sort((a, b) => a.due - b.due || Number(b.stopped) - Number(a.stopped) || b.time - a.time
    || a.id.localeCompare(b.id, "en")).slice(0, 2);
}

export interface PriorityTask { task: PlanningTask; hasStart: boolean }

export function eveningGoal(candidates: ReturnType<typeof eveningCandidates>, nextDay: string, tomorrowStart?: string,
  priority?: PriorityTask) {
  const name = (task: typeof candidates[number]) => `「${task.title}」${task.stopped ? "の続き" : ""}`
    + `（残り${String(task.remainingActions)}個、次は「${task.nextAction}」）`;
  const when = priority?.hasStart ? "本人が変更を望まない限り、合意した開始時刻を動かさない。"
    : tomorrowStart ? `次の開始候補は${tomorrowStart.slice(0, 16).replace("T", " ")}。量が多ければ小さな一歩に分ける案にする。`
    : `${nextDay}の開始時刻は空きが不明なので推測せず、小さな一歩に分ける案にする。`;
  const close = when + "本人が合意した時刻だけを元の題名の plan の start に拾い、就寝時刻を確かめて短く終える。";
  if (priority) {
    const match = candidates.find(task => task.id === priority.task.id);
    const start = priority.hasStart ? "合意済みの開始時刻" : `${nextDay}の開始時刻`;
    return `${match ? name(match) : `「${priority.task.title}」`}は、先に${start}と個数を一つずつ相談する。`
      + "就寝時刻を越える作業は勧めない。時刻を決めたくないときは引く。今日できたことも短く確かめる。" + close;
  }
  return `今日できたことを確かめ、今夜の合意がなければ今日はここまでと提案する。次の候補は${candidates.map(name).join("、予備は")}。`
    + "一覧を読み上げず、本人が別の候補を選ばなければ先頭の1件だけを話す。もう終えたときは話題を切り上げる。"
    + `${nextDay}の開始時刻と個数を相談する。本人が進まなかったと話し、理由をまだ聞いていなければ、対象を名指しして「量が多かった、最初の一歩が分からんかった、場所が合わんかった、どれに近い？」と一度だけ聞く。答えは任意で、深追いしない。体調・病気・薬は記録しない。`
    + close;
}
