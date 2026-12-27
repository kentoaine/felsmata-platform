import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { hasAIConsent } from "../ai/ai-consent";
import type { AppEnv } from "../auth";
import { callPrompt } from "../calls/call-day-answer";
import { buildCallVariables } from "../calls/call-context";
import { callAgent, startBrain } from "../calls/brain/call-brain";
import { earlierPlacements, requestedTarget, shortCallKind, shortKind } from "../calls/brain/call-brain-context";
import { prepareCall, voiceVariables } from "../calls/brain/call-brain-session";
import { LOCAL_LIMIT, SUMMARY_LIMIT } from "../calls/call-memories";
import type { Env } from "../env";
import { HttpError } from "../http";
import { activeMemories, searchCallMemories } from "../memory/memory-search";
import { normalizedId, callRow, categoryRow } from "../models";
import { recordPlacements } from "../planning/placements";
import { schedulerFor } from "../calls/scheduling/scheduler";
import { loadCallWeights } from "../tasks/task-plan";
import { logUpstreamStatus } from "../upstream-log";
import { capture } from "./capture";
import { dayInput } from "../planning/day-input";
import { todaysPlan } from "../planning/today";

const ELEVENLABS = "https://api.elevenlabs.io/v1/convai";

const startCall = dayInput.extend({
  kind: z.enum(["morning", "evening", "checkin", "nudge", "manual"]),
  localMemories: z.array(z.string().max(300)).max(LOCAL_LIMIT).default([]),
  supportsTaskQuestions: z.boolean().default(false),
  supportsCallBrain: z.boolean().default(false),
  shortCallKind: shortCallKind.optional(),
  actionId: z.uuid().toLowerCase().optional(),
  taskId: z.uuid().toLowerCase().optional(),
});

async function elevenLabs<S extends z.ZodType>(env: Env, path: string, schema: S): Promise<z.infer<S>> {
  const response = await fetch(`${ELEVENLABS}/${path}`, { headers: { "xi-api-key": env.ELEVENLABS_API_KEY } });
  if (!response.ok) {
    logUpstreamStatus("ElevenLabs", "conversation_token", response.status);
    throw new HttpError(502, "voice_service_error");
  }
  return schema.parse(await response.json());
}

export const calls = new Hono<AppEnv>()
  .post("/calls", zValidator("json", startCall), async (c) => {
    const db = c.var.db;
    const input = c.req.valid("json");
    const nowIso = new Date(Date.parse(input.now)).toISOString();
    const supported = input.supportsCallBrain;
    const short = supported ? shortKind(input.kind, input.shortCallKind) : undefined;
    const credential = (agent: string) => elevenLabs(c.env, `conversation/token?agent_id=${encodeURIComponent(agent)}`, z.object({ token: z.string() }));
    const [today, categories, recent, memories, taskWeights, legacy] = await Promise.all([
      todaysPlan(db, c.env, c.var.user.userId, input, "call"),
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
      db.select("fm_calls", `select=*&summary=neq.&order=started_at.desc&limit=${String(SUMMARY_LIMIT)}`, callRow),
      activeMemories(db, nowIso),
      loadCallWeights(db),
      supported ? undefined : credential(c.env.ELEVENLABS_AGENT_ID),
    ]);
    const { slotContext, assignments, profile, selection, callProjection, ...context } = today;
    const { plan, tasks } = context;
    const voice = callAgent(c.env, supported, !!short, hasAIConsent(profile));
    const ownOpening = supported && (voice.custom || !!short || input.kind === "evening");
    const [token, history, target] = await Promise.all([
      legacy ?? credential(voice.agent),
      supported && input.kind === "evening" ? earlierPlacements(db, plan.date) : undefined,
      requestedTarget(db, short, input, plan.date, c.env.TIME_ZONE),
    ]);
    const callContext = {
      kind: input.kind, now: input.now, timeZone: c.env.TIME_ZONE, profile, ...context,
      declined: input.declined, calendarUnconfirmed: !input.future?.calendarChecked,
      categories: categories.map((category) => category.name),
      recentSummaries: recent.map((item) => item.summary),
      memories: [...memories.long, ...memories.short],
      localMemories: input.localMemories,
      taskWeights,
    };
    const [[call], known] = await Promise.all([
      db.insert("fm_calls", { kind: input.kind, day_question: ownOpening ? undefined : await callPrompt(selection) }, callRow),
      searchCallMemories(db, callContext),
      recordPlacements(db, { plan, tasks, assignments }, input.now),
    ]);
    if (!call) throw new HttpError(502, "database_error");
    const scheduler = schedulerFor(c.env, c.var.user.userId);
    const question = await scheduler.answered(input.kind);
    if (question) {
      try {
        const [saved] = await db.update("fm_calls", `id=eq.${call.id}`, { missed_call: question }, normalizedId, "id");
        if (!saved) throw new HttpError(502, "database_error");
      } catch (error) {
        await scheduler.restoreUnasked(question);
        throw error;
      }
    }
    const contextWithKnown = { ...callContext, known, plan: ownOpening
      ? { ...plan, decision: { ...plan.decision, question: undefined } } : plan };
    const variables = buildCallVariables(contextWithKnown);
    const prepared = supported ? prepareCall(contextWithKnown, {
      opening: variables.opening_line, source: callProjection, short, history, custom: voice.custom, target,
    }) : undefined;
    const callBrainToken = prepared && voice.custom ? await startBrain(c.env, c.var.user.userId, call.id, prepared) : undefined;
    const conversation = voice.custom && !callBrainToken
      ? await credential(callAgent(c.env, true, !!short, false).agent) : token;
    return c.json({
      callId: call.id,
      conversationToken: conversation.token,
      slotContext, decision: plan.decision,
      variables: prepared ? voiceVariables(variables, prepared, !!callBrainToken) : variables,
      ...(prepared ? { shortCallKind: prepared.short ?? null } : {}),
      ...(callBrainToken ? { callBrainToken } : {}),
    }, 201);
  })
  .route("/capture", capture);
