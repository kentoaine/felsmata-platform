import { z } from "zod";
import type { Db } from "../db";
import type { Env } from "../env";
import { schedulerFor } from "../calls/scheduling/scheduler";

const HOUR_MS = 3_600_000;
const LOOKAHEAD_MS = 8 * 24 * HOUR_MS;
const plannedRow = z.object({ id: z.uuid().toLowerCase(), planned_at: z.string() });

/**
 * 未完了のタスクに合意した開始時刻（planned_at）を読み、利用者の着信の予定に渡す。
 * 合意を変えるところ（通話の反映・タスクの変更・アプリが着信の規則を送り直すとき）で呼ぶ。
 */
export async function syncAgreedStarts(db: Db, env: Pick<Env, "CALL_SCHEDULER">, userId: string, now = Date.now()): Promise<void> {
  const from = new Date(now - HOUR_MS).toISOString();
  const until = new Date(now + LOOKAHEAD_MS).toISOString();
  const rows = await db.select(
    "fm_tasks", `select=id,planned_at&status=eq.open&planned_at=gte.${from}&planned_at=lt.${until}&order=planned_at.asc&limit=40`, plannedRow,
  );
  const starts = rows.map(row => ({ taskId: row.id, start: Date.parse(row.planned_at) })).filter(row => Number.isFinite(row.start));
  await schedulerFor(env, userId).setAgreed(starts.map(row => row.start), starts.map(row => row.taskId));
}
