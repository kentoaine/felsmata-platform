import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { syncAgreedStarts } from "../planning/agreed-starts";
import type { AppEnv } from "../auth";
import { profileRow } from "../models";
import { nextStep } from "../calls/scheduling/ring-decision";
import { callRulesInput, instant } from "../calls/scheduling/schedule-input";
import { schedulerFor } from "../calls/scheduling/scheduler";
import { loadAgreedPlan, syncTaskContact } from "../calls/scheduling/task-contact";
import { hasAIConsent } from "../ai/ai-consent";
import { callSettings } from "../profile-data";

const token = z.string().regex(/^[0-9a-f]{64,200}$/i);
const device = zValidator("json", z.object({ token }));
const registration = zValidator("json", z.object({
  token, environment: z.enum(["sandbox", "production"]).default("production"), deviceId: z.uuid().toLowerCase().optional(),
}));
const notStarted = z.strictObject({
  actionId: z.uuid().toLowerCase(), reason: z.enum(Object.keys(nextStep) as (keyof typeof nextStep)[]).optional(),
  until: instant.optional(),
});
const ringResponse = z.strictObject({ callId: z.uuid().toLowerCase(), response: z.enum(["answered", "declined", "missed"]) });

function devices(channel: "voip" | "push") {
  return new Hono<AppEnv>()
    .put("/", registration, async (c) => {
      const { token, environment, deviceId } = c.req.valid("json");
      await schedulerFor(c.env, c.var.user.userId).setDevice(token, environment, channel, deviceId);
      return c.body(null, 204);
    })
    .delete("/", device, async (c) => {
      await schedulerFor(c.env, c.var.user.userId).removeDevice(c.req.valid("json").token, channel);
      return c.body(null, 204);
    });
}

export const schedule = new Hono<AppEnv>()
  .route("/devices/voip", devices("voip"))
  .route("/devices/push", devices("push"))
  .put("/calls/schedule", zValidator("json", callRulesInput), async (c) => {
    const scheduler = schedulerFor(c.env, c.var.user.userId);
    const input = c.req.valid("json");
    const checkedAt = Date.now();
    const [profile] = await c.var.db.select("fm_profiles",
      "select=onboarded_at,ring_for_calls,updated_at,morning_call_auto,evening_call_auto,evening_call_minutes,wake_minutes,ai_consent_version,ai_consent_at",
      profileRow.pick({ onboarded_at: true, ring_for_calls: true, morning_call_auto: true, evening_call_auto: true, evening_call_minutes: true,
        wake_minutes: true, ai_consent_version: true, ai_consent_at: true }).extend({ updated_at: z.iso.datetime({ offset: true }).optional() }));
    if (input.aiConsent) input.aiConsent = !!profile && hasAIConsent(profile);
    if (!input.aiConsent) delete input.place;
    const { onboarded, ringForCalls } = callSettings(profile);
    const ringUpdatedAt = profile?.updated_at ? Date.parse(profile.updated_at) : (onboarded && ringForCalls ? 0 : checkedAt);
    await scheduler.setRules({
      ...input,
      agreedPlan: onboarded && !input.ladder?.plan ? await loadAgreedPlan(c.var.db, input.timeZone, checkedAt) : undefined,
      onboarded, ringForCalls, ringUpdatedAt,
      morningCallAuto: profile?.morning_call_auto ?? true,
      eveningCallAuto: profile?.evening_call_auto ?? false,
      eveningMinutes: profile && input.eveningMinutes !== null ? profile.evening_call_minutes : input.eveningMinutes,
      wakeMinutes: profile?.wake_minutes,
    }, profile?.ai_consent_at ? Date.parse(profile.ai_consent_at) : undefined);
    if (onboarded && (input.morningMinutes !== null || input.eveningMinutes !== null || input.ladder?.plan?.blocks.length)) {
      await syncTaskContact(c.var.db, c.env, c.var.user.userId, { checkedAt });
    }
    await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    return c.json({ calls: await scheduler.scheduled() });
  })
  .delete("/calls/schedule", async (c) => {
    await schedulerFor(c.env, c.var.user.userId).clear();
    return c.body(null, 204);
  })
  .delete("/calls/quiet", async (c) => {
    await schedulerFor(c.env, c.var.user.userId).resumeCalls();
    return c.body(null, 204);
  })
  .post("/calls/not-started", zValidator("json", notStarted), async c => {
    const input = c.req.valid("json");
    const next = await schedulerFor(c.env, c.var.user.userId).notStarted(input);
    if (!next) return c.json({ error: "action_not_found" }, 404);
    return c.json({ next });
  })
  .delete("/calls/not-started/:actionId", zValidator("param", notStarted.pick({ actionId: true })), async c => {
    const { actionId } = c.req.valid("param");
    const found = await schedulerFor(c.env, c.var.user.userId).cancelNotStarted(actionId);
    return found ? c.body(null, 204) : c.json({ error: "action_not_found" }, 404);
  })
  .post("/calls/ring-response", zValidator("json", ringResponse), async c => {
    const { callId, response } = c.req.valid("json");
    const found = await schedulerFor(c.env, c.var.user.userId).ringResponse(callId, response);
    return found ? c.body(null, 204) : c.json({ error: "ring_not_found" }, 404);
  })
  .post("/calls/ring-test", zValidator("json", z.object({ afterSeconds: z.number().int().min(5).max(600).default(60) })), async (c) => {
    return c.json({ at: await schedulerFor(c.env, c.var.user.userId).ringTest(c.req.valid("json").afterSeconds) }, 202);
  })
  .get("/calls/ring-status", async (c) => c.json(await schedulerFor(c.env, c.var.user.userId).status()));
