import { ACTION_MINUTES } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";

const reaction = z.strictObject({
  eventId: z.uuid(), actionId: z.uuid(), taskId: z.uuid(),
  kind: z.enum(["started", "not_now", "lighter"]),
  reason: z.enum(["no_time", "wrong_place", "not_feeling"]).optional(),
  plannedMinutes: z.int().min(1).max(ACTION_MINUTES.max), at: z.iso.datetime({ offset: true }),
});

export const reactions = new Hono<AppEnv>()
  .post("/recommendations/reactions", zValidator("json", reaction), async c => {
    const { eventId, actionId, taskId, kind, reason, plannedMinutes, at } = c.req.valid("json");
    const accepted = await c.var.db.rpc("fm_record_action_reaction", {
      p_event_id: eventId, p_action_id: actionId, p_task_id: taskId, p_kind: kind, p_reason: reason ?? null,
      p_planned_minutes: plannedMinutes, p_at: at,
    }, z.boolean());
    return accepted ? c.body(null, 204) : c.json({ error: "action_not_found" }, 404);
  });
