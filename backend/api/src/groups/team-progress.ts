import { z } from "zod";
import type { Db } from "../db";

const linkRow = z.object({ group_task_id: z.uuid() });
const idRow = z.object({ id: z.uuid() });

/**
 * iPhone で個人タスクに取りかかった（Inbox から受け入れた・集中を始めた）ことを、つながったチームのタスクに返す。
 * まだ「未着手」のものだけを「進行中」にする。完了は DB のトリガー（sync_linked_done）が返す。
 * 本人の操作はもう済んでいるので、返せなくても操作は失敗にしない（DB の失敗は Db が記録する）。
 */
export async function markLinkedTeamTasksDoing(db: Db, fmTaskId: string): Promise<void> {
  try {
    const links = await db.select("fm_group_task_links", `select=group_task_id&fm_task_id=eq.${fmTaskId}`, linkRow);
    if (links.length === 0) return;
    const ids = links.map((link) => link.group_task_id).join(",");
    await db.update("fm_group_tasks", `id=in.(${ids})&status=eq.todo`, { status: "doing" }, idRow);
  } catch {
    return;
  }
}
