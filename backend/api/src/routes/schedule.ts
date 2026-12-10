import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { callRulesInput, schedulerFor } from "../scheduler";

const voipDevice = zValidator("json", z.object({ token: z.string().regex(/^[0-9a-f]{64,200}$/i) }));

export const schedule = new Hono<AppEnv>()
  .put("/devices/voip", voipDevice, async (c) => {
    await schedulerFor(c.env, c.var.user.userId).setDevice(c.req.valid("json").token);
    return c.body(null, 204);
  })
  .delete("/devices/voip", voipDevice, async (c) => {
    await schedulerFor(c.env, c.var.user.userId).removeDevice(c.req.valid("json").token);
    return c.body(null, 204);
  })
  .put("/calls/schedule", zValidator("json", callRulesInput), async (c) => {
    await schedulerFor(c.env, c.var.user.userId).setRules(c.req.valid("json"));
    return c.body(null, 204);
  })
  .delete("/calls/schedule", async (c) => {
    await schedulerFor(c.env, c.var.user.userId).clear();
    return c.body(null, 204);
  })
  .post("/calls/ring-test", zValidator("json", z.object({ afterSeconds: z.number().int().min(5).max(600).default(60) })), async (c) => {
    return c.json({ at: await schedulerFor(c.env, c.var.user.userId).ringTest(c.req.valid("json").afterSeconds) }, 202);
  })
  .get("/calls/ring-status", async (c) => c.json(await schedulerFor(c.env, c.var.user.userId).status()));
