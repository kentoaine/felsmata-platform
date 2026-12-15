import { z } from "zod";
import type { Env } from "./env";
import { HttpError } from "./http";
import { logUpstreamStatus } from "./upstream-log";

const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});
const errorResponse = z.object({
  error: z.object({ code: z.unknown().optional(), type: z.unknown().optional() }),
});
// iOS は終了と反映に各90秒。終了の抽出30秒と記憶の整理25秒は並列。反映の分類2回と題名づけは各20秒。
const MODEL_TIMEOUT_MS = 30_000;

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/** 構造化出力で 1 回だけ問い合わせる。会話の内容はどこにも保存しない。 */
export async function askStructured<S extends z.ZodType>(
  env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL" | "ANTHROPIC_API_KEY" | "ANTHROPIC_MODEL">,
  request: { name: string; system: string; user: string; schema: S; timeoutMs?: number; signal?: AbortSignal; provider?: "openai" | "anthropic" },
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<z.infer<S>> {
  const claude = request.provider === "anthropic";
  const key = env.ANTHROPIC_API_KEY?.trim() ?? "";
  if (claude && !key) throw new HttpError(502, "model_error");
  const service = claude ? "Anthropic" : "OpenAI";
  const resource = claude ? "messages" : "chat_completions";
  const url = claude ? "https://api.anthropic.com/v1/messages" : "https://api.openai.com/v1/chat/completions";
  const schema = z.toJSONSchema(request.schema);
  const signal = request.signal ?? AbortSignal.timeout(request.timeoutMs ?? MODEL_TIMEOUT_MS);
  const init: RequestInit = {
    method: "POST",
    signal,
    redirect: "error",
    headers: claude
      ? { "x-api-key": key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" }
      : { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(claude ? {
      model: env.ANTHROPIC_MODEL ?? "claude-opus-5-5", max_tokens: 1500,
      system: request.system, messages: [{ role: "user", content: request.user }],
      tools: [{ name: request.name, input_schema: schema }],
      tool_choice: { type: "tool", name: request.name, disable_parallel_tool_use: true },
    } : {
      model: env.OPENAI_MODEL,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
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
  const input = claude ? z.object({
    stop_reason: z.literal("tool_use"),
    content: z.tuple([z.object({ type: z.literal("tool_use"), name: z.literal(request.name), input: z.unknown() })]),
  }).safeParse(body).data?.content[0].input : jsonOrNull(completion.safeParse(body).data?.choices[0]?.message.content ?? "");
  const parsed = request.schema.safeParse(input);
  if (!parsed.success) {
    logUpstreamStatus(service, resource, response.status, { code: "model_output_invalid" });
    throw new HttpError(502, "model_output_invalid");
  }
  return parsed.data;
}

/** 途中で切れた出力は JSON として読めない。例外にせず、形が違うものとして扱う。 */
function jsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
