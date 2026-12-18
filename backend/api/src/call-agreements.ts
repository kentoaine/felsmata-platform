import { z } from "zod";
import { NUDGE_AFTER_MS, NUDGE_EARLY_START_MS, startedAsAgreed } from "./call-rules";
import type { Db } from "./db";
import { titleKey } from "./task-actions";

const instant = z.iso.datetime({ offset: true }).transform(Date.parse);
const lastCall = z.object({
  fm_call_items: z.array(z.object({ title: z.string(), task_id: z.uuid().nullable(), start_at: instant.nullable() })),
});
const agreedTask = z.object({
  id: z.uuid(), title: z.string(), planned_at: instant, status: z.enum(["open", "done"]),
  fm_focus_sessions: z.array(z.object({
    started_at: instant, ended_at: instant.nullable(), planned_minutes: z.int().positive(), paused_seconds: z.int().nonnegative().nullable(),
  })),
});

export interface PreviousStart {
  taskId: string;
  title: string;
  plannedAt: number;
  finished: boolean;
  focus?: { plannedMinutes: number; actualMinutes: number };
}

export async function previousStarts(db: Db, nowIso: string): Promise<PreviousStart[]> {
  const signal = AbortSignal.timeout(2500);
  const [call] = await db.select("fm_calls", "select=fm_call_items(title,task_id:detail->>taskId,start_at:detail->>startAt)"
    + `&ended_at=lte.${nowIso}&order=started_at.desc,id.desc&limit=1`
    + "&fm_call_items.accepted=is.true&fm_call_items.item_group=in.(task,plan)", lastCall, signal);
  const now = Date.parse(nowIso);
  const starts = (call?.fm_call_items ?? []).flatMap(item =>
    item.start_at !== null && item.start_at < now ? [{ ...item, start: item.start_at }] : []);
  if (!starts.length) return [];
  const times = [...new Set(starts.map(s => s.start))];
  const from = new Date(Math.min(...times) - NUDGE_EARLY_START_MS).toISOString();
  const until = new Date(Math.max(...times) + NUDGE_AFTER_MS).toISOString();
  const rows = await db.select("fm_tasks", "select=id,title,planned_at,status,fm_focus_sessions(started_at,ended_at,planned_minutes,paused_seconds)"
    + `&planned_at=in.(${times.map(t => new Date(t).toISOString()).join(",")})&status=in.(open,done)`
    + `&fm_focus_sessions.started_at=gte.${from}&fm_focus_sessions.started_at=lte.${until}&fm_focus_sessions.ended_at=lte.${nowIso}`, agreedTask, signal);
  return starts.flatMap(({ task_id, title, start }) => {
    const matches = rows.filter(row => row.planned_at === start
      && (task_id ? task_id === row.id : titleKey(title.slice(0, 120)) === titleKey(row.title)));
    const [task] = matches;
    if (!task || matches.length !== 1) return [];
    const [session] = task.fm_focus_sessions.filter(s => startedAsAgreed(start, s.started_at)
      && s.ended_at !== null && s.ended_at <= now && s.ended_at >= s.started_at)
      .sort((a, b) => Math.abs(a.started_at - start) - Math.abs(b.started_at - start) || a.started_at - b.started_at);
    const focus = session?.ended_at != null ? {
      plannedMinutes: session.planned_minutes,
      actualMinutes: Math.max(0, Math.floor((session.ended_at - session.started_at) / 1000) - (session.paused_seconds ?? 0)) / 60,
    } : undefined;
    return [{ taskId: task.id, title: task.title, plannedAt: start, finished: task.status === "done", focus }];
  });
}
