import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { plannedCall, type CallScheduler } from "../scheduler";

function schedulerFor(c: { env: AppEnv["Bindings"]; var: AppEnv["Variables"] }): DurableObjectStub<CallScheduler> {
  return c.env.CALL_SCHEDULER.get(c.env.CALL_SCHEDULER.idFromName(c.var.user.userId));
}

export const schedule = new Hono<AppEnv>()
  .put("/devices/voip", zValidator("json", z.object({ token: z.string().regex(/^[0-9a-f]{64,200}$/i) })), async (c) => {
    await schedulerFor(c).setDevice(c.req.valid("json").token);
    return c.body(null, 204);
  })
  .put("/calls/schedule", zValidator("json", z.object({ calls: plannedCall.array().max(24) })), async (c) => {
    await schedulerFor(c).setCalls(c.req.valid("json").calls);
    return c.body(null, 204);
  });
