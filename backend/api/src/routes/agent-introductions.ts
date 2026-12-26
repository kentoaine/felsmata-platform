import { Hono, type Context } from "hono";
import { z } from "zod";
import { introductionKind, topic } from "../agent-introduction";
import { hasStoredAIConsent } from "../ai-consent";
import type { AppEnv } from "../auth";
import { contextBasis, preference } from "../context-items";
import { noStore, validate } from "../group-http";
import { HttpError } from "../http";
import { introductionSpeech } from "../introduction-speech";
import { indexAfterSave } from "../memory-background";
import { replacement, replacementQuestion } from "../memory-context";
import { intake, localStatements } from "../memory-intake";
import { knownAtIntake } from "../memory-matching";
import { oneTask } from "../task-data";
import { decomposeTaskTree } from "../task-decomposition";

const path = "/mcp/introductions";
const param = z.object({ id: z.uuid() });
const request = z.strictObject({ connectionId: z.uuid() });
const candidateKey = z.union([topic, z.uuid()]);
const reply = z.union([
  z.strictObject({ topic, accept: z.boolean() }),
  z.strictObject({ key: candidateKey, accept: z.boolean() }),
]);
const speech = z.strictObject({ topic: topic.optional() });
const failure = z.object({ error: z.enum(["inactive", "conflict", "invalid", "insufficient_scope"]) });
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

function check<T extends Session | { closed: true }>(data: T | z.infer<typeof failure> | null): T {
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
  .post(path, validate("json", request), async c => {
    const { connectionId } = c.req.valid("json");
    const active = extended(c)
      ? await c.var.db.rpc("fm_begin_introduction", { p_grant: connectionId, p_version: 2 }, dialogueResult)
      : await c.var.db.rpc("fm_begin_introduction", { p_grant: connectionId }, legacyResult);
    return present(c, check(active));
  })
  .get(path + "/:id", validate("param", param), async c => {
    return present(c, await read(c, c.req.valid("param").id));
  })
  .patch(path + "/:id", validate("param", param), validate("json", reply), async c => {
    const input = c.req.valid("json");
    const id = c.req.valid("param").id;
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
    const active = await read(c, c.req.valid("param").id);
    const key = c.req.valid("json").topic;
    const allowed = key ? active.items.some(item => keyOf(item) === key && item.answer === "pending")
      : active.phase === "waiting" || active.phase === "opened";
    if (!allowed) throw new HttpError(409, "introduction_changed");
    if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_API_KEY.trim() || !(await consent(c))) throw new HttpError(403, "speech_disabled");
    if (!(await c.env.GROUP_LIMITER.limit({ key: "introduction-speech:" + c.var.user.userId })).success) {
      throw new HttpError(429, "rate_limited");
    }
    return introductionSpeech(c.env, key);
  });
