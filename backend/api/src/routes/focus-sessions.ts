import { MAX_FOCUS_MINUTES, STEP_MINUTES } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";
import { placeTag } from "../planning/day-input";
import { schedulerFor } from "../calls/scheduling/scheduler";
import { markLinkedTeamTasksDoing } from "../groups/team-progress";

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
  stepId: z.uuid().toLowerCase().optional(),
  nodeId: z.uuid().toLowerCase().optional(),
  endReason: z.enum(["timer_done", "action_done", "stopped", "abandoned"]).optional(),
  plannedMinutes: z.number().int().min(1).max(MAX_FOCUS_MINUTES).optional(),
  startedAt: timestamp.refine((value) => {
    const ageMs = Date.now() - Date.parse(value);
    return ageMs >= -focusTimeLimits.maxStartLeadMs && ageMs <= focusTimeLimits.maxStartAgeMs;
  }, "startedAt is outside the accepted time window"),
  endedAt: timestamp.optional(),
  pausedSeconds: z.int32().nonnegative().optional(),
  completed: z.boolean().optional(),
  /** 始めたときの場所。最初に届いた値だけを残す。 */
  place: placeTag.optional(),
}).refine((input) => !input.completed || input.endedAt !== undefined, {
  path: ["endedAt"], error: "endedAt is required for a completed session",
}).superRefine((input, ctx) => {
  if (input.nodeId && input.stepId && input.nodeId !== input.stepId) {
    ctx.addIssue({ code: "custom", path: ["nodeId"], message: "stepId と nodeId は同じ行動を指定してください" });
  }
  if (input.endReason && !input.nodeId && !input.stepId) {
    ctx.addIssue({ code: "custom", path: ["nodeId"], message: "終了理由を記録する行動を指定してください" });
  }
  if (!input.nodeId && !input.endReason && input.completed === undefined) {
    ctx.addIssue({ code: "custom", path: ["nodeId"], message: "旧形式では completed が必要です" });
  }
  if ((input.endReason && !input.endedAt) || (input.nodeId && input.endedAt && !input.endReason)) {
    ctx.addIssue({ code: "custom", path: ["endReason"], message: "終了時刻と終了理由は一緒に指定してください" });
  }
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
    const actionId = input.nodeId ?? input.stepId;
    const rpc = input.endReason ? "fm_finish_focus_session" : "fm_upsert_focus_session";
    const [session] = await c.var.db.rpc(rpc, {
      p_task_id: input.taskId,
      p_step_id: actionId ?? null,
      p_planned_minutes: input.plannedMinutes ?? STEP_MINUTES,
      p_started_at: input.startedAt,
      p_ended_at: input.endedAt ?? null,
      p_completed: input.endReason ? input.endReason === "action_done" : input.completed ?? false,
      p_paused_seconds: input.pausedSeconds ?? null,
      ...(input.endReason ? { p_end_reason: input.endReason } : {}),
    }, idRow.array());
    if (!session) throw new HttpError(404, "task_not_found");
    if (input.place) {
      await c.var.db.rpc("fm_set_focus_place", {
        p_session_id: session.id, p_place_kind: input.place.kind, p_place_name: null,
      }, z.unknown());
    }
    const scheduler = schedulerFor(c.env, c.var.user.userId);
    const at = Date.parse(input.startedAt);
    if (input.endedAt === undefined) {
      await Promise.all([
        scheduler.focusStarted(at, actionId, input.plannedMinutes),
        markLinkedTeamTasksDoing(c.var.db, input.taskId),
      ]);
    } else {
      await scheduler.focusEnded(at, actionId, Date.parse(input.endedAt));
    }
    return c.json(session, 201);
  });
