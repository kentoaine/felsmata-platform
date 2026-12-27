import { z } from "zod";
import { TOOLS } from "../../mcp/agent-tools";
import { AI_CONSENT_VERSION } from "../../ai/ai-consent";
import type { Env } from "../../env";
import { HttpError } from "../../http";

export interface ChatLine { role: "assistant" | "user"; content: string }
export interface FunctionCall { id: string; name: string; arguments: string }
export interface Exchange { call: FunctionCall; result: unknown }
export type SystemTool = "end_call" | "skip_turn";
export interface ChatInput {
  instructions: string;
  prepared: string;
  lines: ChatLine[];
  exchanges: Exchange[];
  systems: SystemTool[];
  allowTools: boolean;
}

export const ANTHROPIC_CALL_VERSIONS: readonly string[] = [];

export function providerConfig(env: Env, consentVersion?: string) {
  const provider = env.CALL_BRAIN_PROVIDER?.trim() || "openai";
  if (provider !== "openai" && provider !== "anthropic") return;
  const claude = provider === "anthropic" && consentVersion === AI_CONSENT_VERSION && ANTHROPIC_CALL_VERSIONS.includes(consentVersion);
  if (!(claude ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY)?.trim()) return;
  if (provider === "anthropic" && !claude) {
    const model = env.OPENAI_MODEL.trim();
    return model ? { claude, models: [model] } : undefined;
  }
  const model = env.CALL_BRAIN_MODEL?.trim() || (claude ? "claude-haiku-5-5" : env.OPENAI_MODEL.trim());
  if (!model) return;
  const alternate = env.CALL_BRAIN_FALLBACK_MODEL?.trim() || (claude ? "claude-sonnet-5-5" : "");
  return { claude, models: alternate && alternate !== model ? [model, alternate] : [model] };
}

function functionSpec(name: string, description: string, input: z.ZodObject) {
  const parameters = z.toJSONSchema(input, { target: "draft-7", io: "input" });
  delete parameters.$schema;
  return { name, description, parameters };
}

const functions = Object.entries(TOOLS).filter(([, tool]) => tool.surfaces.includes("call"))
  .map(([name, { description, input }]) => functionSpec(name, description, input));
const systemTools = {
  end_call: functionSpec("end_call", "本人が通話を終えたいときに切る。", z.strictObject({ reason: z.string() })),
  skip_turn: functionSpec("skip_turn", "本人が考える時間を求めたときに待つ。", z.strictObject({ reason: z.string().optional() })),
};

function parsedObject(args: string) {
  try {
    return z.record(z.string(), z.unknown()).safeParse(JSON.parse(args)).data ?? {};
  } catch {
    return {};
  }
}

function requestBody(input: ChatInput, model: string, claude: boolean) {
  const { instructions, prepared, lines, exchanges, systems, allowTools } = input;
  const tools = [...functions, ...systems.map(name => systemTools[name])];
  const base = { model, stream: true };
  const context = [{ role: "user", content: prepared }, ...lines];
  if (claude) return {
    ...base, max_tokens: 260, system: instructions,
    messages: [...context, ...exchanges.flatMap(({ call, result }) => [
      { role: "assistant", content: [{ type: "tool_use", id: call.id, name: call.name, input: parsedObject(call.arguments) }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: JSON.stringify(result) }] },
    ])],
    tools: tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })),
    tool_choice: allowTools ? { type: "auto", disable_parallel_tool_use: true } : { type: "none" },
  };
  return {
    ...base, store: false, max_completion_tokens: 260, stream_options: { include_usage: true },
    messages: [{ role: "system", content: instructions }, ...context, ...exchanges.flatMap(({ call, result }) => [
      { role: "assistant", content: null, tool_calls: [{ type: "function", id: call.id, function: { name: call.name, arguments: call.arguments } }] },
      { role: "tool", tool_call_id: call.id, content: JSON.stringify(result) },
    ])],
    tools: tools.map(spec => ({ type: "function", function: spec })),
    tool_choice: allowTools ? "auto" : "none", parallel_tool_calls: false,
  };
}

const failure = () => new HttpError(502, "model_error");

async function* events(body: ReadableStream<unknown>, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  let buffer = "";
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw failure();
      size += value.length;
      if (size > 256 * 1024) throw failure();
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/u);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const data = frame.split(/\r?\n/u).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).trimStart()).join("\n");
        if (data) yield data;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

const toolPart = z.object({
  index: z.number().int(), id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});
const openChunk = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    delta: z.object({ content: z.string().nullish(), tool_calls: z.array(toolPart).nullish() }),
  })),
  usage: z.object({ prompt_tokens_details: z.object({ cached_tokens: z.number() }).nullish() }).nullish(),
});

const claudeChunk = z.object({
  type: z.string(), index: z.number().int().optional(),
  message: z.object({ usage: z.object({ cache_read_input_tokens: z.number().optional() }).optional() }).optional(),
  content_block: z.object({ type: z.string(), name: z.string().optional(), id: z.string().optional() }).optional(),
  delta: z.object({ text: z.string().optional(), partial_json: z.string().optional(), stop_reason: z.string().nullish() }).optional(),
});

export type StreamPart =
  | { type: "text"; text: string }
  | { type: "tool"; index: number; id?: string; name?: string; args?: string }
  | { type: "cache"; tokens: number };

function* decodeFrame(frame: string, claude: boolean): Generator<StreamPart, boolean> {
  const json: unknown = JSON.parse(frame);
  if (claude) {
    const { type, index, message, content_block: block, delta } = claudeChunk.parse(json);
    if (type === "error" || (delta?.stop_reason && !["end_turn", "tool_use", "stop_sequence"].includes(delta.stop_reason))) throw failure();
    if (message?.usage?.cache_read_input_tokens) yield { type: "cache", tokens: message.usage.cache_read_input_tokens };
    if (type === "content_block_start" && block?.type === "tool_use" && index !== undefined) {
      yield { type: "tool", index, id: block.id, name: block.name };
    }
    if (delta?.text) yield { type: "text", text: delta.text };
    if (delta?.partial_json && index !== undefined) yield { type: "tool", index, args: delta.partial_json };
    return type === "message_stop";
  }
  const { choices, usage } = openChunk.parse(json);
  const choice = choices[0];
  if (choice?.finish_reason && !["stop", "tool_calls"].includes(choice.finish_reason)) throw failure();
  if (usage?.prompt_tokens_details?.cached_tokens) yield { type: "cache", tokens: usage.prompt_tokens_details.cached_tokens };
  if (choice?.delta.content) yield { type: "text", text: choice.delta.content };
  for (const part of choice?.delta.tool_calls ?? []) {
    yield { type: "tool", index: part.index, id: part.id ?? undefined, name: part.function?.name ?? undefined, args: part.function?.arguments ?? undefined };
  }
  return false;
}

export async function* streamChat(env: Env, input: ChatInput, attempt: number, signal: AbortSignal, consentVersion?: string): AsyncGenerator<StreamPart> {
  const config = providerConfig(env, consentVersion);
  const model = config?.models[attempt];
  if (!config || !model) throw failure();
  const { claude } = config;
  const response = await fetch(claude ? "https://api.anthropic.com/v1/messages" : "https://api.openai.com/v1/chat/completions", {
    method: "POST", signal, redirect: "manual",
    headers: claude ? {
      "Content-Type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY ?? "", "anthropic-version": "2023-06-01",
    } : { "Content-Type": "application/json", Authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify(requestBody(input, model, claude)),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw failure();
  }
  for await (const frame of events(response.body, signal)) {
    if (!claude && frame === "[DONE]") return;
    if (yield* decodeFrame(frame, claude)) return;
  }
  throw failure();
}
