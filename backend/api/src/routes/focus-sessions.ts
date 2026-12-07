import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";

const timestamp = z.iso.datetime({ offset: true });
const idRow = z.object({ id: z.uuid() });
const focusSession = z.object({
  taskId: z.uuid(),
  stepId: z.uuid().optional(),
  plannedMinutes: z.number().int().min(1).max(25),
  startedAt: timestamp,
  endedAt: timestamp.optional(),
  completed: z.boolean(),
}).refine((input) => !input.endedAt || Date.parse(input.endedAt) >= Date.parse(input.startedAt), {
  path: ["endedAt"], error: "endedAt must be at or after startedAt",
});

export const focusSessions = new Hono<AppEnv>()
  .post("/focus-sessions", zValidator("json", focusSession), async (c) => {
    const input = c.req.valid("json");
    const db = c.var.db;
    const visibleTaskQuery = input.stepId
      ? `select=id,fm_task_steps!inner(id)&fm_task_steps.id=eq.${input.stepId}`
      : "select=id";
    const [task] = await db.select("fm_tasks", `id=eq.${input.taskId}&${visibleTaskQuery}`, idRow);
    if (!task) throw new HttpError(404, "task_not_found");
    const [session] = await db.insert("fm_focus_sessions", {
      task_id: input.taskId,
      step_id: input.stepId ?? null,
      planned_minutes: input.plannedMinutes,
      started_at: input.startedAt,
      ended_at: input.endedAt ?? null,
      completed: input.completed,
    }, idRow);
    if (!session) throw new HttpError(502, "database_error");
    return c.json(session, 201);
  });
