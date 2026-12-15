import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { syncAgreedStarts } from "../agreed-starts";
import type { AppEnv } from "../auth";
import { callRulesInput, schedulerFor } from "../scheduler";

const token = z.string().regex(/^[0-9a-f]{64,200}$/i);
const voipDevice = zValidator("json", z.object({ token }));
const voipRegistration = zValidator("json", z.object({ token, environment: z.enum(["sandbox", "production"]).default("production") }));

export const schedule = new Hono<AppEnv>()
  .put("/devices/voip", voipRegistration, async (c) => {
    const { token, environment } = c.req.valid("json");
    await schedulerFor(c.env, c.var.user.userId).setDevice(token, environment);
    return c.body(null, 204);
  })
  .delete("/devices/voip", voipDevice, async (c) => {
    await schedulerFor(c.env, c.var.user.userId).removeDevice(c.req.valid("json").token);
    return c.body(null, 204);
  })
  .put("/calls/schedule", zValidator("json", callRulesInput), async (c) => {
    const scheduler = schedulerFor(c.env, c.var.user.userId);
    await scheduler.setRules(c.req.valid("json"));
    await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    return c.json({ calls: await scheduler.scheduled() });
  })
  .delete("/calls/schedule", async (c) => {
    await schedulerFor(c.env, c.var.user.userId).clear();
    return c.body(null, 204);
  })
  .post("/calls/ring-test", zValidator("json", z.object({ afterSeconds: z.number().int().min(5).max(600).default(60) })), async (c) => {
    return c.json({ at: await schedulerFor(c.env, c.var.user.userId).ringTest(c.req.valid("json").afterSeconds) }, 202);
  })
  .get("/calls/ring-status", async (c) => c.json(await schedulerFor(c.env, c.var.user.userId).status()));
