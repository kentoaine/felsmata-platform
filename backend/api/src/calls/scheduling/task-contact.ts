import { z } from "zod";
import type { Db } from "../../db";
import type { Env } from "../../env";
import { schedulerFor } from "./scheduler";

const pendingTask = z.object({ status: z.enum(["open", "inbox"]) });

export async function syncTaskContact(
  db: Db, env: Partial<Pick<Env, "CALL_SCHEDULER">>, userId: string,
  { checkedAt = Date.now(), hasPending = false }: { checkedAt?: number; hasPending?: boolean } = {},
) {
  if (!env.CALL_SCHEDULER) return;
  const pending = hasPending || (await db.select("fm_tasks", "select=status&status=in.(open,inbox)&limit=1", pendingTask)).length > 0;
  await schedulerFor({ CALL_SCHEDULER: env.CALL_SCHEDULER }, userId).setTaskContact(pending, checkedAt);
}
