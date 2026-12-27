import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { timingSafeEqual } from "hono/utils/buffer";
import { z } from "zod";
import type { Env } from "../env";
import { brainFor, callBrainToken, sharedSecret } from "../calls/brain/call-brain";
import type { TurnInput } from "../calls/brain/call-brain-answer";
import type { GeneratedTurn, TurnRequest } from "../calls/brain/call-brain-history";
import type { ChatLine, SystemTool } from "../calls/brain/call-brain-provider";
import { answerTurn } from "../calls/brain/call-brain-turn";
import { withinDeadline } from "../http";

const completion = z.object({
  stream: z.literal(true).optional(),
  messages: z.array(z.object({
    role: z.string(),
    content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }))]).nullish(),
  })).max(256),
  tools: z.array(z.object({ type: z.literal("function"), function: z.object({ name: z.string() }) })).max(32).nullish(),
});
const tokenField = z.object({ elevenlabs_extra_body: z.object({ call_token: callBrainToken }) });
const systems: SystemTool[] = ["end_call", "skip_turn"];

function turnRequest(input: z.infer<typeof completion>): TurnRequest {
  const messages: ChatLine[] = [];
  for (const { role, content } of input.messages) {
    if (role !== "assistant" && role !== "user") continue;
    const value = typeof content === "string" ? content : content?.filter(p => p.type === "text").map(p => p.text).join("") ?? "";
    messages.push({ role, content: value.slice(0, 4096) });
  }
  const names = new Set(input.tools?.map(t => t.function.name));
  return { messages: messages.slice(-64), canNote: names.has("note_item"), systems: systems.filter(name => names.has(name)) };
}

type StreamInput = Omit<TurnInput, "send"> & { remember: (record: GeneratedTurn) => Promise<boolean> };

function stream(input: StreamInput) {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const signal = AbortSignal.any([input.signal, abort.signal]);
  const id = "chatcmpl-" + crypto.randomUUID();
  const created = Math.floor(input.received / 1000);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let first = true;
      const chunk = (delta: Record<string, unknown>, finish: "stop" | "tool_calls" | null = null) => {
        signal.throwIfAborted();
        const choices = [{ index: 0, delta: { ...(first ? { role: "assistant" } : {}), ...delta }, finish_reason: finish }];
        controller.enqueue(encoder.encode("data: " + JSON.stringify({
          id, object: "chat.completion.chunk", created, model: "felsmata-call", choices,
        }) + "\n\n"));
        first = false;
      };
      try {
        const answer = await answerTurn({ ...input, signal, send: content => { chunk({ content }); } });
        signal.throwIfAborted();
        const saved = await withinDeadline(Math.min(1200, answer.remainingMs), () => input.remember(answer.record));
        const tools = answer.clientTools.filter(t => t.name !== "note_item" || saved);
        if (tools.length) chunk({ tool_calls: tools.map(({ name, args, id }, index) => ({
          index, id: id ?? "call_" + crypto.randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) },
        })) });
        chunk({}, tools.length ? "tool_calls" : "stop");
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch {
        if (!abort.signal.aborted) controller.error(new Error("call_stream_closed"));
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" } });
}

type BrainEndpoint = { Bindings: Env; Variables: { received: number; secret: string } };

export const callBrain = new Hono<BrainEndpoint>()
  .post("/v1/chat/completions",
    async (c, next) => {
      c.set("received", Date.now());
      const secret = sharedSecret(c.env);
      if (!secret || !c.env.CALL_BRAIN) return c.json({ error: "unavailable" }, 503);
      const bearer = c.req.header("Authorization");
      if (!bearer || !await timingSafeEqual(bearer, "Bearer " + secret)) return c.json({ error: "unauthorized" }, 401);
      c.set("secret", secret);
      await next();
    },
    bodyLimit({ maxSize: 384 * 1024, onError: c => c.json({ error: "invalid_input" }, 413) }),
    async c => {
      const { received, secret } = c.var;
      const raw: unknown = await c.req.json().catch(() => undefined);
      const token = tokenField.safeParse(raw);
      if (!token.success) return c.json({ error: "unauthorized" }, 401);
      const input = completion.safeParse(raw);
      if (!input.success) return c.json({ error: "invalid_input" }, 400);
      const name = token.data.elevenlabs_extra_body.call_token;
      const request = turnRequest(input.data);
      if (request.messages.some(line => line.content.includes(name) || line.content.includes(secret))) {
        return c.json({ error: "invalid_input" }, 400);
      }
      const brain = brainFor(c.env, name);
      if (!brain) return c.json({ error: "unavailable" }, 503);
      const state = await withinDeadline(1800, () => brain.begin(request.messages, received));
      if (!state) return c.json({ error: "unauthorized" }, 401);
      return stream({
        ...state, env: c.env, request, received, signal: c.req.raw.signal,
        use: (tool, args, text) => brain.use(tool, args, text),
        remember: record => brain.remember(record),
      });
    });
