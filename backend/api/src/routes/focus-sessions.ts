import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";

const timestamp = z.iso.datetime({ offset: true });
const idRow = z.object({ id: z.uuid() });
const focusTimeLimits = {
  maxStartAgeMs: 24 * 60 * 60 * 1000,
  maxStartLeadMs: 5 * 60 * 1000,
  maxDurationMs: 4 * 60 * 60 * 1000,
};
const focusSession = z.object({
  taskId: z.uuid(),
  stepId: z.uuid().optional(),
  plannedMinutes: z.number().int().min(1).max(25),
  startedAt: timestamp.refine((value) => {
    const ageMs = Date.now() - Date.parse(value);
    return ageMs >= -focusTimeLimits.maxStartLeadMs && ageMs <= focusTimeLimits.maxStartAgeMs;
  }, "startedAt is outside the accepted time window"),
  endedAt: timestamp.optional(),
  completed: z.boolean(),
}).refine((input) => !input.completed || input.endedAt !== undefined, {
  path: ["endedAt"], error: "endedAt is required for a completed session",
}).refine((input) => {
  if (input.endedAt === undefined) return true;
  const durationMs = Date.parse(input.endedAt) - Date.parse(input.startedAt);
  return durationMs >= 0 && durationMs <= focusTimeLimits.maxDurationMs;
}, { path: ["endedAt"], error: "session duration is outside the accepted range" });

export const focusSessions = new Hono<AppEnv>()
  .post("/focus-sessions", zValidator("json", focusSession), async (c) => {
    const input = c.req.valid("json");
    const [session] = await c.var.db.rpc("fm_upsert_focus_session", {
      p_task_id: input.taskId,
      p_step_id: input.stepId ?? null,
      p_planned_minutes: input.plannedMinutes,
      p_started_at: input.startedAt,
      p_ended_at: input.endedAt ?? null,
      p_completed: input.completed,
    }, idRow.array());
    if (!session) throw new HttpError(404, "task_not_found");
    return c.json(session, 201);
  });
