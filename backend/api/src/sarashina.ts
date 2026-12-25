import { z } from "zod";
import type { Env } from "./env";
import { readLimitedJson } from "./http";
import { suitableMemory } from "./life-context";
import { draftInstructions, draftStyle, validDraft, type DraftStyle } from "./muripo-text";
import { containsPersonalData, redactForEmbedding } from "./personal-data";
import { logUpstreamStatus } from "./upstream-log";

export const EMBEDDING_MODEL = "sarashina3-embedding";
const chatModel = "sarashina3.2-mini-thinking";
const chatAnswer = z.object({
  model: z.literal(chatModel),
  choices: z.tuple([z.object({
    finish_reason: z.literal("stop"),
    message: z.object({
      role: z.literal("assistant"), content: z.string(), refusal: z.null().optional(), tool_calls: z.tuple([]).nullish(),
    }),
  })]),
});
const answer = z.object({ data: z.tuple([z.object({ embedding: z.array(z.number()).length(1536) })]) });

function permittedTopic(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[‐‑‒–—―−]/gu, "-").trim();
  if (!normalized || !suitableMemory(normalized)) return false;
  const compact = normalized.replace(/\s+/gu, "");
  if (/受診|健診|検診|診察|クリニック|歯医者|予防接種|体重|血中酸素|体脂肪|倦怠感|体力低下|座標/u.test(compact)) return false;
  if (/息切れ|動悸|悪寒|咳が|鼻水|呼吸数|安静時脈|血液検査|胸痛|体温計/u.test(compact)) return false;
  return !/\b(?:health|heart[ _-]?rate|blood[ _-]?(?:pressure|sugar)|sleep|fever|fatigue|headache|diagnosis|hospital|clinic|spo2)\b/iu.test(normalized);
}

export function canSendToSarashina(text: string): boolean {
  return permittedTopic(text) && !containsPersonalData(text);
}

export function embeddingInput(text: string, displayName = "") {
  if (!permittedTopic(text)) return;
  const safe = redactForEmbedding(text, displayName);
  if (safe && canSendToSarashina(safe)) return safe;
}

export async function embed(
  env: Pick<Env, "SARASHINA_API_KEY">, text: string, task: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY", signal: AbortSignal,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  displayName = "",
): Promise<number[] | undefined> {
  const input = embeddingInput(text, displayName);
  if (!env.SARASHINA_API_KEY?.trim() || !input) return;
  let status = 0;
  try {
    signal.throwIfAborted();
    const response = await fetcher("https://api.sarashina.ai/v1/embeddings", {
      method: "POST", signal, redirect: "error",
      headers: { Authorization: "Bearer " + env.SARASHINA_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: EMBEDDING_MODEL, input, task_type: task }),
    });
    status = response.status;
    if (response.ok) {
      const { data: [{ embedding }] } = answer.parse(await readLimitedJson(response));
      signal.throwIfAborted();
      const scale = Math.max(...embedding.map(Math.abs));
      if (scale > 0) {
        const scaled = embedding.map(value => value / scale);
        const length = Math.hypot(...scaled);
        return scaled.map(value => value / length);
      }
    } else {
      await response.body?.cancel();
    }
  } catch {
    status = signal.aborted ? 0 : status;
  }
  logUpstreamStatus("Sarashina", "embeddings", status);
}

export async function composeMuripo(
  env: Pick<Env, "SARASHINA_API_KEY" | "SARASHINA_MODEL">, style: DraftStyle,
): Promise<string | undefined> {
  const model = env.SARASHINA_MODEL ?? chatModel;
  if (!env.SARASHINA_API_KEY?.trim() || model !== chatModel) return;
  const input = draftStyle.parse(style);
  const signal = AbortSignal.timeout(8000);
  let status = 0;
  try {
    const response = await fetch("https://api.sarashina.ai/v1/chat/completions", {
      method: "POST", signal, redirect: "error",
      headers: { Authorization: "Bearer " + env.SARASHINA_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, reasoning_effort: "low", max_completion_tokens: 4096, stream: false,
        messages: [
          { role: "system", content: draftInstructions(input) },
          { role: "user", content: JSON.stringify(input) },
        ],
      }),
    });
    status = response.status;
    if (response.ok) {
      const { choices: [{ message }] } = chatAnswer.parse(await readLimitedJson(response, 256 * 1024));
      signal.throwIfAborted();
      if (validDraft(message.content, input)) return message.content;
    } else {
      await response.body?.cancel();
    }
  } catch {
    status = signal.aborted ? 0 : status;
  }
  logUpstreamStatus("Sarashina", "chat_completions", status);
}
