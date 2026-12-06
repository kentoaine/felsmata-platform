import { z } from "zod";
import type { Env } from "./env";
import { HttpError } from "./http";

const completion = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/** 構造化出力で 1 回だけ問い合わせる。会話の内容はどこにも保存しない。 */
export async function askStructured<S extends z.ZodType>(
  env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL">,
  request: { name: string; system: string; user: string; schema: S },
  fetcher: Fetcher = (input, init) => fetch(input, init),
): Promise<z.infer<S>> {
  const response = await fetcher("https://api.openai.com/v1/chat/completions", {
    method: "POST",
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
  });
  if (!response.ok) throw new HttpError(502, "model_error");
  const content = completion.parse(await response.json()).choices[0]?.message.content ?? "";
  const parsed = request.schema.safeParse(JSON.parse(content));
  if (!parsed.success) throw new HttpError(502, "model_output_invalid");
  return parsed.data;
}
