import { Hono, type Context } from "hono";
import { z } from "zod";
import { introductionKind, questionKey, topic } from "../agent-introduction";
import { hasStoredAIConsent } from "../ai-consent";
import { isMaskedText } from "../personal-data";
import type { AppEnv } from "../auth";
import { contextBasis, preference, routine } from "../context-items";
import { noStore, validate } from "../group-http";
import { HttpError } from "../http";
import { introductionSpeech, legacyIntroductionSpeech } from "../introduction-speech";
import { linkClient } from "../oauth";
import { indexAfterSave } from "../memory-background";
import { replacement, replacementQuestion } from "../memory-context";
import { intake, localPreference, localStatements } from "../memory-intake";
import { knownAtIntake } from "../memory-matching";
import { compact, spokenDays, spokenWindow, unclear } from "../placement-rule";
import { oneTask } from "../task-data";
import { decomposeTaskTree } from "../task-decomposition";

const path = "/mcp/introductions";
const param = z.object({ id: z.uuid() });
const request = z.strictObject({ connectionId: z.uuid() });
const start = request.extend({
  questions: questionKey.array().min(1).max(5).refine(keys => new Set(keys).size === keys.length),
  followUp: z.boolean().optional(),
});
const text = z.string().min(1).max(240).refine(value => !/\p{Cs}/u.test(value) && Array.from(value).length <= 120);
const selection = z.strictObject({ item: z.uuid(), text: text.optional() });
const decision = selection.extend({ accept: z.boolean() });
const candidateKey = z.union([topic, z.uuid()]);
const reply = z.union([
  decision,
  z.strictObject({ topic, accept: z.boolean() }),
  z.strictObject({ key: candidateKey, accept: z.boolean() }),
]);
const speech = z.union([z.strictObject({ question: questionKey }), selection, z.strictObject({ topic: topic.optional() })]);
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
const memoryCandidate = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preference"), structured: preference, observed_at: z.iso.datetime({ offset: true }) }),
  z.object({ kind: z.enum(["work_style", "project"]), structured: z.null(), observed_at: z.iso.datetime({ offset: true }) }),
]);
const itemFields = z.object({
  text: z.string().min(1).max(200), basis: contextBasis,
  due_on: z.iso.date().nullable(), answer: z.enum(["pending", "accepted", "declined", "exists"]),
  pending_context_id: z.uuid().optional(), replacement: replacement.optional(),
});
const legacyItem = itemFields.extend({
  topic, kind: z.enum(["task", "memory"]), intake: memoryCandidate.optional(),
});
const dialogueItem = itemFields.extend({
  key: candidateKey, kind: introductionKind, evidence: z.string().nullable(),
  question: z.string().min(1), first: z.boolean(),
});
const session = z.object({
  id: z.uuid(), phase: z.enum(["waiting", "opened", "ready", "done"]), expires_at: z.iso.datetime({ offset: true }),
  items: legacyItem.array().max(3), created_task: z.uuid().nullish(),
});
const dialogue = session.extend({
  source_label: z.string().min(1),
  items: dialogueItem.extend({ intake: memoryCandidate.optional(), observed_at: z.iso.datetime({ offset: true }) }).array().max(12),
});
const legacyResult = z.union([failure, session]).nullable();
const dialogueResult = z.union([failure, dialogue]).nullable();
type Session = z.infer<typeof session> | z.infer<typeof dialogue>;
type Item = Session["items"][number];
const keyOf = (item: Item) => "topic" in item ? item.topic : item.key;

function extended(c: Context<AppEnv>) {
  const versions = c.req.queries("v");
  return versions?.length === 1 && versions[0] === "2";
}

function check<T extends Session | Conversation | { closed: true }>(data: T | z.infer<typeof failure> | null): T {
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

async function speak(c: Context<AppEnv>, id: string, input: { question: z.infer<typeof questionKey> } | z.infer<typeof selection>) {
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

async function read(c: Context<AppEnv>, id: string) {
  const active = check(extended(c)
    ? await c.var.db.rpc("fm_read_introduction", { p_id: id, p_version: 2 }, dialogueResult)
    : await c.var.db.rpc("fm_read_introduction", { p_id: id }, legacyResult));
  if (active.id !== id) throw new HttpError(409, "introduction_changed");
  return active;
}

async function reviewMemory(c: Context<AppEnv>, id: string, key: string) {
  const active = await read(c, id);
  const item = active.items.find(entry => keyOf(entry) === key && entry.kind !== "task" && entry.answer === "pending");
  if (!item) return;
  const free = "key" in item && item.evidence !== null;
  const seed = free ? localStatements(item.text)[0] : item.intake;
  const observedAt = free ? item.observed_at : item.intake?.observed_at;
  if (!seed || !observedAt) throw new HttpError(409, "introduction_changed");
  const [known, allowed] = await Promise.all([knownAtIntake(c.var.db), consent(c)]);
  const [outcome] = await intake(c.env, {
    candidates: [{ kind: seed.kind, structured: seed.structured, statement: item.text, basis: item.basis,
      evidence: free ? item.evidence : null }],
    observedAt, consent: allowed, known, confirmedKind: true,
  });
  if (outcome?.status === "same") return { same: true };
  if (outcome?.status !== "pending") throw new HttpError(409, "introduction_changed");
  return {
    kind: outcome.item.kind, confidence: outcome.item.confidence, replacement: outcome.item.replacement,
    ...(free ? { structured: outcome.item.structured } : {}),
  };
}

async function present(c: Context<AppEnv>, data: Session, approved?: Item) {
  const speaks = Boolean(c.env.ELEVENLABS_API_KEY && c.env.ELEVENLABS_API_KEY.trim());
  let allowed = (approved !== undefined || speaks) && await consent(c);
  if (approved && allowed) {
    indexAfterSave(c);
    if (data.created_task && approved.kind === "task") {
      const task = await oneTask(c.var.db, data.created_task).catch(() => null);
      if (task?.status === "open" && task.source === "mcp" && task.decompose_failed && task.title === approved.text) {
        const allowGeneration = async () => {
          const current = await read(c, data.id).catch(() => null);
          return !!current?.items.some(item => keyOf(item) === keyOf(approved) && item.answer === "accepted") && await consent(c);
        };
        await decomposeTaskTree(c.var.db, c.env, task, { allowGeneration }).catch(() => false);
      }
    }
  }
  if (approved) {
    data = await read(c, data.id);
    if (!data.items.some(item => keyOf(item) === keyOf(approved) && item.answer === "accepted")) {
      throw new HttpError(409, "introduction_changed");
    }
    allowed = allowed && speaks && await consent(c);
  }
  const view = { id: data.id, phase: data.phase, expires_at: data.expires_at, speech_enabled: allowed && speaks };
  if ("source_label" in data) {
    return c.json({ ...view, source_label: data.source_label, items: data.items.map(item => dialogueItem.parse(item)) });
  }
  const items = data.items.map(({ intake: internal, ...item }) => ({
    ...item, ...(item.replacement ? { question: replacementQuestion(item.replacement, item.text) } : {}),
    ...(internal ? { observed_at: internal.observed_at } : {}),
  }));
  return c.json({ ...view, items });
}

export const agentIntroductions = new Hono<AppEnv>()
  .use(path, noStore)
  .use(path + "/*", noStore)
  .post(path, validate("json", z.union([start, request])), async c => {
    const input = c.req.valid("json");
    const { connectionId } = input;
    if ("questions" in input) {
      const data = await c.var.db.rpc("fm_begin_introduction", {
        p_grant: connectionId, p_questions: input.questions, p_follow_up: input.followUp ?? false,
      }, result);
      return showConversation(c, check(data));
    }
    const active = extended(c)
      ? await c.var.db.rpc("fm_begin_introduction", { p_grant: connectionId, p_version: 2 }, dialogueResult)
      : await c.var.db.rpc("fm_begin_introduction", { p_grant: connectionId }, legacyResult);
    return present(c, check(active));
  })
  .get(path + "/:id", validate("param", param), async c => {
    const id = c.req.valid("param").id;
    if (extended(c)) return present(c, await read(c, id));
    const data = check(await c.var.db.rpc("fm_read_introduction", { p_id: id }, z.union([legacyResult, conversation])));
    if (data.id !== id) throw new HttpError(409, "introduction_changed");
    return "turns" in data ? showConversation(c, data) : present(c, data);
  })
  .patch(path + "/:id", validate("param", param), validate("json", reply), async c => {
    const input = c.req.valid("json");
    const id = c.req.valid("param").id;
    if ("item" in input) return decide(c, id, input);
    if (extended(c) !== ("key" in input)) throw new HttpError(400, "invalid_input");
    const key = "key" in input ? input.key : input.topic;
    const review = input.accept ? await reviewMemory(c, id, key) : undefined;
    const args = { p_id: id, p_topic: key, p_accept: input.accept };
    const data = check("key" in input
      ? await c.var.db.rpc("fm_decide_introduction", { ...args, p_review: review ?? null, p_version: 2 }, dialogueResult)
      : await c.var.db.rpc("fm_decide_introduction", { ...args, p_review: review }, legacyResult));
    const changed = data.items.find(item => keyOf(item) === key);
    if (!changed || changed.answer === "pending" || (changed.answer === "declined") === input.accept) {
      throw new HttpError(409, "introduction_changed");
    }
    return present(c, data, changed.answer === "accepted" ? changed : undefined);
  })
  .delete(path + "/:id", validate("param", param), async c => {
    check(await c.var.db.rpc("fm_close_introduction", { p_id: c.req.valid("param").id },
      z.union([failure, z.object({ closed: z.literal(true) })]).nullable()));
    return c.body(null, 204);
  })
  .post(path + "/:id/speech", validate("param", param), validate("json", speech), async c => {
    const input = c.req.valid("json");
    const id = c.req.valid("param").id;
    if ("question" in input || "item" in input) return speak(c, id, input);
    const active = await read(c, id);
    const key = input.topic;
    const allowed = key ? active.items.some(item => keyOf(item) === key && item.answer === "pending")
      : active.phase === "waiting" || active.phase === "opened";
    if (!allowed) throw new HttpError(409, "introduction_changed");
    if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_API_KEY.trim() || !(await consent(c))) throw new HttpError(403, "speech_disabled");
    if (!(await c.env.GROUP_LIMITER.limit({ key: "introduction-speech:" + c.var.user.userId })).success) {
      throw new HttpError(429, "rate_limited");
    }
    return legacyIntroductionSpeech(c.env, key);
  });
