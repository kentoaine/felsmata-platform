import { planDayStart } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { AI_CONSENT_VERSION, grantedAIVersion } from "../ai/ai-consent";
import type { AppEnv } from "../auth";
import { callPrompt } from "../calls/call-day-answer";
import { buildCallVariables, legacyQuestion } from "../calls/call-context";
import { callAgent, startBrain } from "../calls/brain/call-brain";
import { earlierPlacements, requestedTarget, shortCallKind, shortKind, startedActions } from "../calls/brain/call-brain-context";
import { prepareCall, voiceVariables } from "../calls/brain/call-brain-session";
import { agreedStart } from "../calls/brief/call-brief";
import { toolMaterial } from "../calls/brief/tools";
import { recordedOffers } from "../calls/brief/offers";
import { personalFact, eventTitle } from "../calls/brief/material";
import { listCallTasks } from "../tasks/task-data";
import { LOCAL_LIMIT, SUMMARY_LIMIT } from "../calls/call-memories";
import type { Env } from "../env";
import { HttpError } from "../http";
import { noStore } from "../groups/group-http";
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
  kind: callRow.shape.kind,
  personalFacts: personalFact.array().max(24).default([]),
  eventTitles: eventTitle.array().max(40).default([]),
  localMemories: z.array(z.string().max(300)).max(LOCAL_LIMIT).default([]),
  supportsTaskQuestions: z.boolean().default(false),
  supportsTaskDecisions: z.boolean().default(false),
  supportsCallBrain: z.boolean().default(false),
  shortCallKind: shortCallKind.optional(),
  actionId: z.uuid().toLowerCase().optional(),
  taskId: z.uuid().toLowerCase().optional(),
}).refine(input => input.kind !== "intake" || input.supportsTaskDecisions);

async function elevenLabs<S extends z.ZodType>(env: Env, path: string, schema: S): Promise<z.infer<S>> {
  const response = await fetch(`${ELEVENLABS}/${path}`, { headers: { "xi-api-key": env.ELEVENLABS_API_KEY } });
  if (!response.ok) {
    logUpstreamStatus("ElevenLabs", "conversation_token", response.status);
    throw new HttpError(502, "voice_service_error");
  }
  return schema.parse(await response.json());
}

export const calls = new Hono<AppEnv>()
  .post("/calls", noStore, zValidator("json", startCall, (result, c) => {
    if (!result.success) return c.json({ error: "invalid_input" }, 400);
  }), async (c) => {
    const db = c.var.db;
    const { personalFacts: facts, eventTitles: titles, ...input } = c.req.valid("json");
    const now = Date.parse(input.now);
    const nowIso = new Date(now).toISOString();
    const supported = input.supportsCallBrain;
    const short = shortKind(input.kind, input.shortCallKind);
    const credential = (agent: string) => elevenLabs(c.env, `conversation/token?agent_id=${encodeURIComponent(agent)}`, z.object({ token: z.string() }));
    const [today, categories, recent, memories, taskWeights, legacy, subjects] = await Promise.all([
      todaysPlan(db, c.env, c.var.user.userId, input, "call"),
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
      db.select("fm_calls", `select=*&summary=neq.&order=started_at.desc&limit=${String(SUMMARY_LIMIT)}`, callRow),
      activeMemories(db, nowIso),
      loadCallWeights(db),
      supported ? undefined : credential(c.env.ELEVENLABS_AGENT_ID),
      listCallTasks(db),
    ]);
    const { slotContext, assignments, profile, selection, callProjection, ...context } = today;
    const { plan, tasks } = context;
    const version = grantedAIVersion(profile);
    const personalFacts = version === AI_CONSENT_VERSION ? facts : [];
    const eventTitles = version === AI_CONSENT_VERSION ? titles : [];
    const legacyQuestionCall = !supported && input.kind !== "intake" && !personalFacts.length && !eventTitles.length;
    const voice = callAgent(c.env, supported, !!short, input.kind === "intake" ? undefined : version);
    const dayStart = planDayStart(plan.date, c.env.TIME_ZONE);
    const checkStarted = input.kind === "manual" && tasks.some(task => {
      const start = agreedStart(task.planned_at, dayStart);
      return start !== undefined && start < now;
    });
    const [token, history, target, started] = await Promise.all([
      legacy ?? credential(voice.agent),
      input.kind === "evening" ? earlierPlacements(db, plan.date) : undefined,
      requestedTarget(db, short, input, plan.date, c.env.TIME_ZONE),
      checkStarted ? startedActions(db, plan.date, c.env.TIME_ZONE) : undefined,
    ]);
    const callContext = {
      kind: input.kind, now: input.now, timeZone: c.env.TIME_ZONE, profile, ...context,
      supportsTaskDecisions: input.supportsTaskDecisions,
      declined: input.declined, calendarUnconfirmed: !input.future?.calendarChecked,
      categories: categories.map((category) => category.name),
      recentSummaries: recent.map((item) => item.summary),
      memories: [...memories.long, ...memories.short],
      localMemories: input.localMemories,
      taskWeights, places: input.places, subjects, started,
    };
    const known = await searchCallMemories(db, callContext);
    const contextWithKnown = { ...callContext, known, personalFacts, eventTitles };
    const singleQuestion = legacyQuestionCall ? legacyQuestion(contextWithKnown) : undefined;
    const { brief, material, prepared } = prepareCall(contextWithKnown, {
      singleQuestion, source: callProjection, short, history, custom: voice.custom, target,
      consultation: input.kind === "nudge" && (!input.actionId || !!input.taskId),
    });
    const [[call]] = await Promise.all([
      db.insert("fm_calls", {
        kind: input.kind, day_question: singleQuestion ? await callPrompt(selection) : undefined,
        offers: material.projection ? recordedOffers(brief.offers, material.projection.engine) : [],
        summary_from_approval: material.events.some(event => event.title),
      }, callRow),
      c.env.MORNING_DRAFT_ENABLED === "true" ? undefined : recordPlacements(db, { plan, tasks, assignments }, input.now),
    ]);
    if (!call) throw new HttpError(502, "database_error");
    const scheduler = schedulerFor(c.env, c.var.user.userId);
    const question = await scheduler.answered(input.kind, input.actionId ? { actionId: input.actionId } : undefined);
    if (question) {
      try {
        const [saved] = await db.update("fm_calls", `id=eq.${call.id}`, { missed_call: question }, normalizedId, "id");
        if (!saved) throw new HttpError(502, "database_error");
      } catch (error) {
        await scheduler.restoreUnasked(question);
        throw error;
      }
    }
    const variables = buildCallVariables(contextWithKnown, { brief, material });
    const callBrainToken = voice.custom ? await startBrain(c.env, c.var.user.userId, call.id, prepared) : undefined;
    const toolToken = !callBrainToken && c.env.CALL_BRAIN ? await startBrain(c.env, c.var.user.userId, call.id, prepared, {
      material: toolMaterial(material), accessToken: c.var.user.accessToken, consent: !!version,
    }) : undefined;
    const voiceData = supported ? voiceVariables(variables, prepared, !!callBrainToken) : variables;
    const conversation = voice.custom && !callBrainToken
      ? await credential(callAgent(c.env, true, !!short).agent) : token;
    return c.json({
      callId: call.id,
      conversationToken: conversation.token,
      slotContext, decision: plan.decision,
      variables: callBrainToken ? voiceData : {
        ...voiceData, secret__call_token: toolToken ? "Bearer " + toolToken : "", secret__call_id: toolToken ? call.id : "",
      },
      ...(supported ? { shortCallKind: prepared.short ?? null } : {}),
      ...(callBrainToken ? { callBrainToken } : {}),
    }, 201);
  })
  .route("/capture", capture);
