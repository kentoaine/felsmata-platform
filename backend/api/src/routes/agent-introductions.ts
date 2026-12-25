import { Hono, type Context } from "hono";
import { z } from "zod";
import { topic } from "../agent-introduction";
import { hasStoredAIConsent } from "../ai-consent";
import type { AppEnv } from "../auth";
import { noStore, validate } from "../group-http";
import { HttpError } from "../http";
import { introductionSpeech } from "../introduction-speech";
import { indexAfterSave } from "../memory-background";
import { oneTask } from "../task-data";
import { decomposeTaskTree } from "../task-decomposition";

const path = "/mcp/introductions";
const param = z.object({ id: z.uuid() });
const request = z.strictObject({ connectionId: z.uuid() });
const reply = z.strictObject({ topic, accept: z.boolean() });
const speech = z.strictObject({ topic: topic.optional() });
const failure = z.object({ error: z.enum(["inactive", "conflict", "invalid", "insufficient_scope"]) });
const session = z.object({
  id: z.uuid(), phase: z.enum(["waiting", "opened", "ready", "done"]), expires_at: z.iso.datetime({ offset: true }),
  items: z.array(z.object({
    topic, text: z.string().min(1).max(200), basis: z.enum(["user_said", "inferred"]), kind: z.enum(["task", "memory"]),
    due_on: z.iso.date().nullable(), answer: z.enum(["pending", "accepted", "declined", "exists"]),
  })).max(3),
  created_task: z.uuid().nullish(),
});
const result = z.union([failure, session]).nullable();
type Session = z.infer<typeof session>;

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
  const active = check(await c.var.db.rpc("fm_read_introduction", { p_id: id }, result));
  if (active.id !== id) throw new HttpError(409, "introduction_changed");
  return active;
}

async function present(c: Context<AppEnv>, data: Session, approved?: Session["items"][number]) {
  const speaks = Boolean(c.env.ELEVENLABS_API_KEY && c.env.ELEVENLABS_API_KEY.trim());
  let allowed = (approved !== undefined || speaks) && await consent(c);
  if (approved && allowed) {
    indexAfterSave(c);
    if (data.created_task && approved.kind === "task") {
      const task = await oneTask(c.var.db, data.created_task).catch(() => null);
      if (task?.status === "open" && task.source === "mcp" && task.decompose_failed && task.title === approved.text) {
        const allowGeneration = async () => {
          const current = await read(c, data.id).catch(() => null);
          return !!current?.items.some(item => item.topic === approved.topic && item.answer === "accepted") && await consent(c);
        };
        await decomposeTaskTree(c.var.db, c.env, task, { allowGeneration }).catch(() => false);
      }
    }
  }
  if (approved) {
    data = await read(c, data.id);
    if (!data.items.some(item => item.topic === approved.topic && item.answer === "accepted")) {
      throw new HttpError(409, "introduction_changed");
    }
    allowed = allowed && speaks && await consent(c);
  }
  const view = { id: data.id, phase: data.phase, expires_at: data.expires_at, items: data.items };
  return c.json({ ...view, speech_enabled: allowed && speaks });
}

export const agentIntroductions = new Hono<AppEnv>()
  .use(path, noStore)
  .use(path + "/*", noStore)
  .post(path, validate("json", request), async c => {
    const { connectionId } = c.req.valid("json");
    const active = await c.var.db.rpc("fm_begin_introduction", { p_grant: connectionId }, result);
    return present(c, check(active));
  })
  .get(path + "/:id", validate("param", param), async c => {
    return present(c, await read(c, c.req.valid("param").id));
  })
  .patch(path + "/:id", validate("param", param), validate("json", reply), async c => {
    const input = c.req.valid("json");
    const data = check(await c.var.db.rpc("fm_decide_introduction", {
      p_id: c.req.valid("param").id, p_topic: input.topic, p_accept: input.accept,
    }, result));
    const changed = data.items.find(item => item.topic === input.topic);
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
    const allowed = key ? active.items.some(item => item.topic === key && item.answer === "pending")
      : active.phase === "waiting" || active.phase === "opened";
    if (!allowed) throw new HttpError(409, "introduction_changed");
    if (!c.env.ELEVENLABS_API_KEY || !c.env.ELEVENLABS_API_KEY.trim() || !(await consent(c))) throw new HttpError(403, "speech_disabled");
    if (!(await c.env.GROUP_LIMITER.limit({ key: "introduction-speech:" + c.var.user.userId })).success) {
      throw new HttpError(429, "rate_limited");
    }
    return introductionSpeech(c.env, key);
  });
