import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";
import { schedulerFor } from "../scheduler";
import { markLinkedTeamTasksDoing } from "../team-progress";

const timestamp = z.iso.datetime({ offset: true });
const idRow = z.object({ id: z.uuid() });
const focusTimeLimits = {
  maxStartAgeMs: 24 * 60 * 60 * 1000,
  maxStartLeadMs: 5 * 60 * 1000,
  maxDurationMs: 4 * 60 * 60 * 1000,
};

function sessionDurationMs(start: string, end: string): number {
  const wholeMilliseconds = Date.parse(end) - Date.parse(start);
  const subMillisecondPart = (time: string) => Number(`0.${time.match(/\.\d{3}(\d+)/)?.[1] ?? "0"}`);
  return wholeMilliseconds + (subMillisecondPart(end) - subMillisecondPart(start));
}

const focusSession = z.object({
  taskId: z.uuid(),
  stepId: z.uuid().optional(),
  plannedMinutes: z.number().int().min(1).max(25),
  startedAt: timestamp.refine((value) => {
    const ageMs = Date.now() - Date.parse(value);
    return ageMs >= -focusTimeLimits.maxStartLeadMs && ageMs <= focusTimeLimits.maxStartAgeMs;
  }, "startedAt is outside the accepted time window"),
  endedAt: timestamp.optional(),
  pausedSeconds: z.int32().nonnegative().optional(),
  completed: z.boolean(),
}).refine((input) => !input.completed || input.endedAt !== undefined, {
  path: ["endedAt"], error: "endedAt is required for a completed session",
}).superRefine((input, ctx) => {
  if (input.endedAt === undefined) return;
  const durationMs = sessionDurationMs(input.startedAt, input.endedAt);
  if (!(durationMs >= 0 && durationMs <= focusTimeLimits.maxDurationMs)) {
    ctx.addIssue({ code: "custom", path: ["endedAt"], message: "session duration is outside the accepted range" });
  }
  if (input.pausedSeconds !== undefined && input.pausedSeconds * 1000 > durationMs) {
    ctx.addIssue({ code: "custom", path: ["pausedSeconds"], message: "pausedSeconds exceeds session duration" });
  }
});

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
      p_paused_seconds: input.pausedSeconds ?? null,
    }, idRow.array());
    if (!session) throw new HttpError(404, "task_not_found");
    if (input.endedAt === undefined) {
      await Promise.all([
        schedulerFor(c.env, c.var.user.userId).focusStarted(Date.parse(input.startedAt)),
        markLinkedTeamTasksDoing(c.var.db, input.taskId),
      ]);
    }
    return c.json(session, 201);
  });
