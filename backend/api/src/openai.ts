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
// 長い通話の抽出に30秒を許し、分解を2回試しても iOS の反映期限90秒のうち30秒を残す。
const MODEL_TIMEOUT_MS = 30_000;

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/** 構造化出力で 1 回だけ問い合わせる。会話の内容はどこにも保存しない。 */
export async function askStructured<S extends z.ZodType>(
  env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL">,
  request: { name: string; system: string; user: string; schema: S; timeoutMs?: number },
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<z.infer<S>> {
  const signal = AbortSignal.timeout(request.timeoutMs ?? MODEL_TIMEOUT_MS);
  const init: RequestInit = {
    method: "POST",
    signal,
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.OPENAI_MODEL,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.user },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: request.name, strict: true, schema: z.toJSONSchema(request.schema) },
      },
    }),
  };
  let response: Response;
  let body: unknown;
  try {
    response = await fetcher("https://api.openai.com/v1/chat/completions", init);
    body = await response.json().catch(() => {
      signal.throwIfAborted();
      return null;
    });
  } catch {
    logUpstreamStatus("OpenAI", "chat_completions", 0, { code: "fetch_failed" });
    throw new HttpError(502, "model_error");
  }
  if (!response.ok) {
    const error = errorResponse.safeParse(body).data?.error;
    logUpstreamStatus("OpenAI", "chat_completions", response.status, error);
    throw new HttpError(502, "model_error");
  }
  const content = completion.safeParse(body).data?.choices[0]?.message.content ?? "";
  const parsed = request.schema.safeParse(jsonOrNull(content));
  if (!parsed.success) {
    logUpstreamStatus("OpenAI", "chat_completions", response.status, { code: "model_output_invalid" });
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
