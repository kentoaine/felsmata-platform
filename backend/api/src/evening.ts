import { PLAN_DAY_START_MINUTE, atLocal, delayedTaskProposals, planDateFor } from "@felsmata/rhythm";
import { z } from "zod";
import type { Db } from "./db";
import type { TaskWithSteps } from "./models";

const timestamp = z.iso.datetime({ offset: true });
const history = z.object({
  id: z.uuid(),
  fm_placements: z.array(z.object({ step_id: z.uuid().nullable(), placed_at: timestamp })),
  fm_focus_sessions: z.array(z.object({
    step_id: z.uuid().nullable(), started_at: timestamp, ended_at: timestamp.nullable(), completed: z.boolean(),
  })),
});
type History = z.infer<typeof history>;

export async function historyBeforeReplanning(db: Db, now: string, timeZone: string) {
  const date = planDateFor(now, timeZone);
  const from = new Date(atLocal(date, PLAN_DAY_START_MINUTE, timeZone)).toISOString();
  const until = new Date(now).toISOString();
  const query = "select=id,fm_placements(step_id,placed_at),fm_focus_sessions(step_id,started_at,ended_at,completed)"
    + `&status=eq.open&fm_placements.plan_date=eq.${date}&fm_placements.outcome=eq.pending&fm_placements.placed_at=lt.${until}`
    + `&fm_focus_sessions.started_at=gte.${from}&fm_focus_sessions.started_at=lte.${until}&order=id.asc`;
  return db.select("fm_tasks", query, history, AbortSignal.timeout(2500)).catch(() => []);
}

function unfinished(task: TaskWithSteps, row: History, now: string) {
  const at = Date.parse(now);
  const steps = new Map(task.fm_task_steps.filter(step => !step.done_at).map(step => [step.id, step]));
  if (task.fm_task_steps.length && !steps.size) return;
  const sessions = row.fm_focus_sessions.filter(s => Date.parse(s.started_at) <= at)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const latest = sessions[0];
  if (latest && (!latest.ended_at || Date.parse(latest.ended_at) > at)) return;
  const started = new Set<string>();
  for (const session of sessions) {
    if (session.step_id === null && session !== latest) break;
    if (session.step_id && started.has(session.step_id)) continue;
    if (session.ended_at && !session.completed && Date.parse(session.ended_at) <= at
      && Date.parse(session.ended_at) > Date.parse(session.started_at) && (!session.step_id || steps.has(session.step_id))) {
      return { stopped: true, time: Date.parse(session.ended_at) };
    }
    if (!session.step_id) break;
    started.add(session.step_id);
  }
  const missed = row.fm_placements.filter(p => p.step_id && steps.has(p.step_id) && Date.parse(p.placed_at) < at
    && !sessions.some(s => !s.step_id || s.step_id === p.step_id))
    .sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at) || String(a.step_id).localeCompare(String(b.step_id), "en"))[0];
  const step = missed?.step_id && steps.get(missed.step_id);
  if (!missed || !step) return;
  const time = Date.parse(missed.placed_at);
  const [proposal] = delayedTaskProposals([{
    id: task.id, title: task.title, status: "open", remainingMinutes: step.minutes, firstStep: step.title,
  }], now, [{ taskId: task.id, start: missed.placed_at, end: new Date(time + step.minutes * 60_000).toISOString() }]);
  return { stopped: false, time, minutes: proposal?.steps[0]?.estimatedMinutes };
}

export function eveningCandidates(tasks: TaskWithSteps[], rows: History[], now: string) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return tasks.flatMap(task => {
    const row = byId.get(task.id);
    if (!row || task.status !== "open" || task.completed_at || (task.planned_at && Date.parse(task.planned_at) >= Date.parse(now))) return [];
    const work = unfinished(task, row, now);
    return work ? [{ id: task.id, title: task.title, due: task.due_at ? Date.parse(task.due_at) : Infinity, ...work }] : [];
  }).sort((a, b) => a.due - b.due || Number(b.stopped) - Number(a.stopped) || b.time - a.time
    || a.id.localeCompare(b.id, "en")).slice(0, 2);
}

export function eveningGoal(candidates: ReturnType<typeof eveningCandidates>, nextDay: string, tomorrowStart?: string) {
  const names = candidates.map(task => `「${task.title}」` + (task.stopped ? "の続き" : task.minutes ? `（まず${String(task.minutes)}分の案）` : ""));
  const when = tomorrowStart ? `次の開始候補は${tomorrowStart.slice(0, 16).replace("T", " ")}。量が多ければ小さな一歩に分ける案にする。`
    : `${nextDay}の開始時刻は空きが不明なので推測せず、小さな一歩に分ける案にする。`;
  return `今日できたことを確かめ、今日はここまでと提案する。次の候補は${names.join("、予備は")}。`
    + "一覧を読み上げず、本人が別の候補を選ばなければ先頭の1件だけを話す。もう終えたときや見送りなら話題を切り上げる。"
    + `${nextDay}に回す案を先に出し、理由をまだ聞いていなければ「何か引っかかったこと、一つだけある？」と一度だけ聞く。答えは任意で、深追いしない。体調・病気・薬は記録しない。`
    + when + "本人が合意した時刻だけを元の題名の plan の start に拾い、就寝時刻を確かめて短く終える。";
}
