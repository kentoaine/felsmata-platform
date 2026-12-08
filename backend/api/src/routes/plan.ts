import { planDateFor, type FreeWindow } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { buildDayPlan, type DayPlan } from "../day-plan";
import type { Db } from "../db";
import type { Env } from "../env";
import { busyInterval, conditionRow, sleepNight, type TaskWithSteps } from "../models";
import { recordPlacements } from "../placements";
import { loadProfile } from "./profile";
import { listTasks } from "./tasks";

const PREP_LEAD_MS = 30 * 60_000;
const planCondition = z.object({
  day: conditionRow.shape.day,
  level: conditionRow.shape.level.nullish(),
  score: conditionRow.shape.score.nullish(),
});

export const dayInput = z.object({
  now: z.iso.datetime({ offset: true }),
  events: busyInterval.array().max(60),
  sleep: sleepNight.array().max(21),
});
export type DayInput = z.infer<typeof dayInput>;

export async function todaysPlan(
  db: Db, env: Pick<Env, "TIME_ZONE">, userId: string, input: DayInput,
): Promise<{ plan: DayPlan; tasks: TaskWithSteps[]; currentWindow?: FreeWindow }> {
  const today = planDateFor(input.now, env.TIME_ZONE);
  const [profile, tasks, rows] = await Promise.all([
    loadProfile(db, userId),
    listTasks(db, "status=eq.open"),
    db.select("fm_condition_daily", `select=day,level,score&day=eq.${today}&limit=1`, planCondition),
  ]);
  const condition = rows.find((row) => row.day === today && row.level != null && row.score != null);
  const { currentWindow, ...plan } = await buildDayPlan({
    ...input, timeZone: env.TIME_ZONE, profile, tasks, level: condition?.level, score: condition?.score,
  });
  return { plan, tasks, currentWindow };
}

/** 外部 AI が開始 30 分前までに下ごしらえできるよう、最初の集中ごとに依頼を置く。 */
async function queuePrepRequests(db: Db, plan: DayPlan, tasks: TaskWithSteps[], now: number): Promise<void> {
  const seen = new Set<string>();
  const requests = plan.blocks.flatMap((block) => {
    const task = tasks.find((item) => item.id === block.taskId);
    if (block.kind !== "focus" || !task || seen.has(task.id) || block.start - now < PREP_LEAD_MS) return [];
    seen.add(task.id);
    return [{
      task_id: task.id,
      starts_at: new Date(block.start).toISOString(),
      instructions: `「${task.title}」の「${block.title}」に取りかかります。始める前に、関連する資料や情報を集めて要点を3つにまとめてください。${task.goal ? `ゴール: ${task.goal}` : ""}`.slice(0, 600),
    }];
  });
  if (requests.length > 0) {
    await db.upsert("fm_prep_requests", "task_id,starts_at", requests, z.object({ id: z.uuid() }));
  }
}

export const plan = new Hono<AppEnv>()
  .post("/plan/today", zValidator("json", dayInput), async (c) => {
    const input = c.req.valid("json");
    const { plan: day, tasks } = await todaysPlan(c.var.db, c.env, c.var.user.userId, input);
    await Promise.all([
      queuePrepRequests(c.var.db, day, tasks, Date.parse(input.now)),
      recordPlacements(c.var.db, day, tasks, input.now),
    ]);
    return c.json(day);
  });
