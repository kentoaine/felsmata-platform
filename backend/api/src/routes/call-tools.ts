import { Hono } from "hono";
import { z } from "zod";
import { AI_CONSENT_VERSION, hasStoredAIConsent } from "../ai/ai-consent";
import type { AppEnv } from "../auth";
import { brainFor, callBrainToken } from "../calls/brain/call-brain";
import { recordedOffers, voiceOffer } from "../calls/brief/offers";
import { openTools } from "../calls/brief/tool-session";
import { checkChange, detail, findTimes, toolRequest, withCalendar } from "../calls/brief/tools";
import { saveOffers } from "../calls/call-offers";
import { Db } from "../db";
import { noStore } from "../groups/group-http";
import { readLimitedJson, withinDeadline } from "../http";
import { callRow } from "../models";

const unavailable = { status: "unavailable", spoken: "いまは確かめられん" };
const denied = { error: "invalid_call" };
const body = z.record(z.string(), z.unknown());
const activeCall = callRow.pick({ id: true, ended_at: true });

export const callTools = new Hono<AppEnv>()
  .post("/v1/call-tools/:name", noStore, async c => {
    const token = callBrainToken.safeParse(/^Bearer ([^ ]+)$/iu.exec(c.req.header("Authorization") ?? "")?.[1]).data;
    const callId = z.uuid().safeParse(c.req.header("X-Call-Id")).data;
    if (!token || !callId) return c.json(denied, 401);
    const result = await withinDeadline(2300, async signal => {
      const args = body.safeParse(await readLimitedJson(new Response(c.req.raw.body), 12 * 1024).catch(() => null)).data;
      const request = args && !("name" in args) && toolRequest.safeParse({ ...args, name: c.req.param("name") }).data;
      if (!request) return c.json({ error: "invalid_input" }, 400);
      signal.throwIfAborted();
      const state = await brainFor(c.env, token)?.toolState(callId, request);
      if (state === undefined) return c.json(denied, 401);
      if (state === null) return c.json(unavailable);
      const { material, accessToken, consent } = await openTools(token, callId, state.source);
      const db = new Db(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY, accessToken);
      const [[call], allowed] = await Promise.all([
        db.select("fm_calls", "select=id,ended_at&id=eq." + callId, activeCall, signal),
        consent ? hasStoredAIConsent(db, signal, material.events.some(event => event.title) ? AI_CONSENT_VERSION : undefined) : true,
      ]);
      if (!call || call.ended_at || call.id !== callId || !allowed || Date.now() >= state.expiresAt) return c.json(denied, 401);
      const subject = material.tasks.find(t => t.ref === request.task);
      if (!subject) return c.json({ error: "unknown_task" }, 400);
      if (request.name === "task_detail") return c.json(detail(subject));
      if (!material.engine) return c.json(unavailable);
      const engine = withCalendar(material.engine, state.elapsed, state.busy);
      if (request.name === "check_change") return c.json(checkChange(engine, subject, request));
      const offers = findTimes(material, engine, subject, request, state.busy, signal);
      signal.throwIfAborted();
      await saveOffers(db, callId, recordedOffers(offers, engine), signal);
      if (Date.now() >= state.expiresAt) return c.json(denied, 401);
      return c.json({ offers: offers.map(offer => voiceOffer(offer, subject.ref)) });
    });
    return result ?? c.json(unavailable);
  });
