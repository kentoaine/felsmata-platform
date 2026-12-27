import { z } from "zod";
import type { Env } from "../env";
import { HttpError } from "../http";
import { logUpstreamStatus } from "../upstream-log";

const completion = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullish(),
    message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }).optional(),
  })).min(1),
});
const errorResponse = z.object({
  error: z.object({ code: z.unknown().optional(), type: z.unknown().optional() }),
});
// iOS は終了と反映に各90秒。終了の抽出30秒と記憶の整理25秒は並列。タスクの分解には個別の期限を使う。
export const MODEL_TIMEOUT_MS = 30_000;

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;
type ModelEnv = Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL" | "ANTHROPIC_API_KEY" | "ANTHROPIC_MODEL">;
export type StructuredRequest<S extends z.ZodType> = {
  name: string; system: string; user: string; schema: S; timeoutMs?: number; signal?: AbortSignal;
  provider?: "openai" | "anthropic";
};
type Inspect = { inspect: true; repair?: string; outputSchema?: z.ZodType };
type Incomplete = { kind: "length" | "invalid_json"; output: unknown };
type Inspected<S extends z.ZodType> =
  | Incomplete
  | { kind: "schema"; output: unknown; issues: z.core.$ZodIssue[] }
  | { kind: "valid"; output: unknown; value: z.infer<S> };

/** 構造化出力で 1 回だけ問い合わせる。会話の内容はどこにも保存しない。 */
export function askStructured<S extends z.ZodType>(
  env: ModelEnv, request: StructuredRequest<S> & Inspect, fetcher?: Fetcher,
): Promise<Inspected<S>>;
export function askStructured<S extends z.ZodType>(
  env: ModelEnv, request: StructuredRequest<S>, fetcher?: Fetcher,
): Promise<z.infer<S>>;
export async function askStructured<S extends z.ZodType>(
  env: ModelEnv, request: StructuredRequest<S> & Partial<Inspect>,
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<z.infer<S> | Inspected<S>> {
  const claude = request.provider === "anthropic";
  const key = env.ANTHROPIC_API_KEY?.trim() ?? "";
  if (claude && !key) throw new HttpError(502, "model_error");
  const service = claude ? "Anthropic" : "OpenAI";
  const resource = claude ? "messages" : "chat_completions";
  const url = claude ? "https://api.anthropic.com/v1/messages" : "https://api.openai.com/v1/chat/completions";
  const schema = z.toJSONSchema(request.outputSchema ?? request.schema);
  const signal = request.signal ?? AbortSignal.timeout(request.timeoutMs ?? MODEL_TIMEOUT_MS);
  const messages = [{ role: "user", content: request.user }];
  if (request.repair) messages.push({ role: "user", content: request.repair });
  const init: RequestInit = {
    method: "POST",
    signal,
    redirect: "manual",
    headers: claude
      ? { "x-api-key": key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" }
      : { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(claude ? {
      model: env.ANTHROPIC_MODEL ?? "claude-opus-5-5", max_tokens: 1500,
      system: request.system, messages,
      tools: [{ name: request.name, input_schema: schema }],
      tool_choice: { type: "tool", name: request.name, disable_parallel_tool_use: true },
    } : {
      model: env.OPENAI_MODEL,
      messages: [{ role: "system", content: request.system }, ...messages],
      response_format: {
        type: "json_schema",
        json_schema: { name: request.name, strict: true, schema },
      },
    }),
  };
  let response: Response;
  let body: unknown;
  try {
    response = await fetcher(url, init);
    body = await response.json().catch(() => {
      signal.throwIfAborted();
      return null;
    });
    signal.throwIfAborted();
  } catch {
    logUpstreamStatus(service, resource, 0, { code: "fetch_failed" });
    throw new HttpError(502, "model_error");
  }
  if (!response.ok) {
    const error = errorResponse.safeParse(body).data?.error;
    logUpstreamStatus(service, resource, response.status, error);
    throw new HttpError(502, "model_error");
  }
  const result = readOutput(body, claude, request.name);
  if (result?.kind === "received") {
    const { output } = result;
    const parsed = request.schema.safeParse(output);
    if (parsed.success) return request.inspect ? { kind: "valid", output, value: parsed.data } : parsed.data;
    if (request.inspect) return { kind: "schema", output, issues: parsed.error.issues };
  } else if (request.inspect && result) return result;
  logUpstreamStatus(service, resource, response.status, { code: "model_output_invalid" });
  throw new HttpError(502, "model_output_invalid");
}

function readOutput(body: unknown, claude: boolean, name: string): Incomplete | { kind: "received"; output: unknown } | undefined {
  if (claude) {
    const stop = z.object({ stop_reason: z.string() }).safeParse(body).data?.stop_reason;
    if (stop === "max_tokens") return { kind: "length", output: null };
    if (stop !== "tool_use") return;
    const tool = z.object({ type: z.literal("tool_use"), name: z.literal(name), input: z.unknown() });
    const reply = z.object({ content: z.tuple([tool]) }).safeParse(body);
    return reply.success ? { kind: "received", output: reply.data.content[0].input } : { kind: "invalid_json", output: null };
  }
  const choice = completion.safeParse(body).data?.choices[0];
  const text = choice?.message?.content;
  if (choice?.finish_reason === "length") return { kind: "length", output: text ?? null };
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter" || text == null) return;
  try {
    return { kind: "received", output: JSON.parse(text) as unknown };
  } catch {
    return { kind: "invalid_json", output: text };
  }
}
