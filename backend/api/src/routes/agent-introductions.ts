import { Hono, type Context } from "hono";
import { z } from "zod";
import { questionKey } from "../mcp/agent-introduction";
import { hasStoredAIConsent } from "../ai/ai-consent";
import { isMaskedText } from "../ai/personal-data";
import type { AppEnv } from "../auth";
import { contextBasis, routine } from "../memory/context-items";
import { noStore, validate } from "../groups/group-http";
import { HttpError } from "../http";
import { introductionSpeech } from "../mcp/introduction-speech";
import { linkClient } from "../mcp/oauth";
import { indexAfterSave } from "../memory/memory-background";
import { localPreference } from "../memory/memory-intake";
import { compact, spokenDays, spokenWindow, unclear } from "../planning/placement-rule";
import { oneTask } from "../tasks/task-data";
import { decomposeTaskTree } from "../tasks/task-decomposition";

const path = "/mcp/introductions";
const param = z.object({ id: z.uuid() });
const start = z.strictObject({
  connectionId: z.uuid(),
  questions: questionKey.array().min(1).max(5).refine(keys => new Set(keys).size === keys.length),
  followUp: z.boolean().optional(),
});
const text = z.string().min(1).max(240).refine(value => !/\p{Cs}/u.test(value) && Array.from(value).length <= 120);
const selection = z.strictObject({ item: z.uuid(), text: text.optional() });
const decision = selection.extend({ accept: z.boolean() });
const speech = z.union([z.strictObject({ question: questionKey }), selection]);
const failure = z.object({ error: z.enum(["inactive", "conflict", "invalid", "insufficient_scope"]) });
const entry = z.object({
  id: z.uuid(), text, basis: contextBasis, evidence: z.string().nullable(), due_on: z.iso.date().nullable(),
  answer: z.enum(["pending", "accepted", "declined", "exists"]), masked: z.boolean(), created_task: z.uuid().nullable(),
});
const conversation = z.object({
  id: z.uuid(), phase: z.enum(["waiting", "talking", "review", "done"]), expires_at: z.iso.datetime({ offset: true }),
  client: linkClient, source_label: z.string().min(1),
  turns: z.object({
    question: questionKey, ask: z.string().min(1), state: z.enum(["asked", "answered"]), items: entry.array().max(3),
  }).array().max(5),
});
const result = z.union([failure, conversation]).nullable();
type Conversation = z.infer<typeof conversation>;

function check<T extends Conversation | { closed: true }>(data: T | z.infer<typeof failure> | null): T {
  if (!data) throw new HttpError(404, "introduction_inactive");
  if ("error" in data) {
    if (data.error === "insufficient_scope") throw new HttpError(403, "insufficient_scope");
    if (data.error === "invalid") throw new HttpError(400, "invalid_input");
    if (data.error === "conflict") throw new HttpError(409, "introduction_changed");
    throw new HttpError(404, "introduction_inactive");
  }
  return data;
}

async function consent(c: Context<AppEnv>) {
  return hasStoredAIConsent(c.var.db, AbortSignal.timeout(2500)).catch(() => false);
}

function checkSession(data: z.infer<typeof result>, id: string) {
  const active = check(data);
  if (active.id !== id) throw new HttpError(409, "introduction_changed");
  return active;
}

async function readConversation(c: Context<AppEnv>, id: string) {
  return checkSession(await c.var.db.rpc("fm_read_introduction", { p_id: id }, result), id);
}

function selected(data: Conversation, input: z.infer<typeof selection>) {
  for (const { question, items } of data.turns) {
    const item = items.find(row => row.id === input.item);
    if (item) {
      const value = input.text ?? item.text;
      if (!isMaskedText(item.text, value)) throw new HttpError(400, "invalid_input");
      return { question, item, value };
    }
  }
  throw new HttpError(400, "invalid_input");
}

function planCondition(question: z.infer<typeof questionKey>, statement: string) {
  if (question !== "routine" && question !== "rhythm") return null;
  const value = compact(statement).replace(/[。.]$/u, "");
  if (unclear.test(value)) return null;
  if (question === "rhythm") {
    const shape = localPreference(value);
    if (shape?.contextKind !== "place") return shape ?? null;
    const { place, load, stance } = shape.context;
    return { contextKind: "place", context: { place, load, stance } };
  }
  if (/今週|来週|今度|明日|今回|毎月|[0-9]+[月日]|休み|中止|なし|ない|なく|ません|未定|変更/u.test(value)) return null;
  const weekdays = spokenDays(value);
  const times = spokenWindow(value);
  if (times.length !== 2 || (/\d/u.test(value) && !/(?:から|[~〜-])(?:翌日?)?(?:午[前後]|朝|夜|深夜)?\d/u.test(value))) return null;
  return routine.safeParse({ weekdays, startMinute: times[0], endMinute: times[1] }).data ?? null;
}

async function speechLimiter(c: Context<AppEnv>) {
  const { ELEVENLABS_API_KEY, INTRODUCTION_SPEECH_LIMITER } = c.env;
  if (ELEVENLABS_API_KEY && ELEVENLABS_API_KEY.trim() && INTRODUCTION_SPEECH_LIMITER && await consent(c)) {
    return INTRODUCTION_SPEECH_LIMITER;
  }
}

async function showConversation(c: Context<AppEnv>, data: Conversation) {
  return c.json({ ...data, speech_enabled: !!(await speechLimiter(c)) });
}

async function speak(c: Context<AppEnv>, id: string, input: z.infer<typeof speech>) {
  const data = await readConversation(c, id);
  const value = "question" in input
    ? data.turns.find(turn => turn.question === input.question)?.ask
    : selected(data, input).value;
  if (!value) throw new HttpError(409, "introduction_changed");
  const limiter = await speechLimiter(c);
  if (!limiter) throw new HttpError(403, "speech_disabled");
  const { success } = await limiter.limit({ key: c.var.user.userId });
  if (!success) throw new HttpError(429, "rate_limited");
  return introductionSpeech(c.env, "question" in input ? "question" : "answer", value);
}

async function decide(c: Context<AppEnv>, id: string, input: z.infer<typeof decision>) {
  const { question, item, value } = selected(await readConversation(c, id), input);
  const data = checkSession(await c.var.db.rpc("fm_decide_introduction", {
    p_id: id, p_item: item.id, p_accept: input.accept, p_text: value,
    p_condition: input.accept ? planCondition(question, value) : null,
  }, result), id);
  const changed = selected(data, input).item;
  if (changed.text !== value || changed.answer === "pending" || (changed.answer === "declined") === input.accept) {
    throw new HttpError(409, "introduction_changed");
  }
  if (question !== "tasks" || changed.answer !== "accepted" || !changed.created_task) {
    return showConversation(c, data);
  }
  const approved = (current: Conversation) => current.turns.some(turn => turn.question === "tasks" && turn.items.some(row =>
    row.id === item.id && row.answer === "accepted" && row.created_task === changed.created_task && row.text === value));
  const task = await consent(c) ? await oneTask(c.var.db, changed.created_task).catch(() => null) : null;
  if (task?.status === "open" && task.source === "mcp" && task.decompose_failed && task.title === value) {
    const allowGeneration = async () => {
      const current = await readConversation(c, id).catch(() => null);
      return !!current && approved(current) && await consent(c);
    };
    indexAfterSave(c, task.id);
    await decomposeTaskTree(c.var.db, c.env, task, { allowGeneration }).catch(() => false);
  }
  const current = await readConversation(c, id);
  if (!approved(current)) throw new HttpError(409, "introduction_changed");
  return showConversation(c, current);
}

export const agentIntroductions = new Hono<AppEnv>()
  .use(path, noStore)
  .use(path + "/*", noStore)
  .post(path, validate("json", start), async c => {
    const { connectionId, questions, followUp } = c.req.valid("json");
    const data = await c.var.db.rpc("fm_begin_introduction", {
      p_grant: connectionId, p_questions: questions, p_follow_up: followUp ?? false,
    }, result);
    return showConversation(c, check(data));
  })
  .get(path + "/:id", validate("param", param), async c => {
    return showConversation(c, await readConversation(c, c.req.valid("param").id));
  })
  .patch(path + "/:id", validate("param", param), validate("json", decision), c => {
    return decide(c, c.req.valid("param").id, c.req.valid("json"));
  })
  .delete(path + "/:id", validate("param", param), async c => {
    check(await c.var.db.rpc("fm_close_introduction", { p_id: c.req.valid("param").id },
      z.union([failure, z.object({ closed: z.literal(true) })]).nullable()));
    return c.body(null, 204);
  })
  .post(path + "/:id/speech", validate("param", param), validate("json", speech), c => {
    return speak(c, c.req.valid("param").id, c.req.valid("json"));
  });
