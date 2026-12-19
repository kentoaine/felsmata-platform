import { z } from "zod";
import type { Env } from "./env";
import { readLimitedJson } from "./http";
import { suitableMemory } from "./life-context";
import { draftInstructions, draftStyle, validDraft, type DraftStyle } from "./muripo-text";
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

function luhn(digits: string) {
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    const value = Number(digits[i]) * ((digits.length - i) % 2 === 0 ? 2 : 1);
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

function containsPhoneOrCard(text: string) {
  const separated = text.replace(/[\s().・/ー-]+/gu, " ");
  for (const [run] of separated.matchAll(/\+?\d+(?: \d+)*/gu)) {
    const groups = run.split(" ");
    for (let start = 0; start < groups.length; start++) {
      let digits = "";
      for (const group of groups.slice(start)) {
        digits += group;
        if (digits.length > 19) break;
        if (/^(?:0\d{9,10}|\+810?\d{8,10})$/u.test(digits)) return true;
        if (digits.length >= 13 && !digits.startsWith("+") && luhn(digits)) return true;
      }
    }
  }
  return false;
}

export function suitableTitle(text: string) {
  return suitableMemory(text) && !/受診|健診|検診|診察|クリニック|歯医者|予防接種|体重|血中酸素/u.test(text.normalize("NFKC").replace(/[\p{Cf}\s]+/gu, ""));
}

export function canSendToSarashina(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[‐‑‒–—―−]/gu, "-").trim();
  if (!normalized || !suitableTitle(normalized)) return false;
  const compact = normalized.replace(/\s+/gu, "");
  if (/\S@\S+[.。]\S/u.test(compact) || containsPhoneOrCard(normalized)) return false;
  const address = normalized.replace(/(?<=\d)\s*[-ー]\s*(?=\d)/gu, "-");
  if (/〒|(?<!\d)\d{3}[\s-]?\d{4}(?!\d)/u.test(address)) return false;
  if (/丁目|番地|号室|(?:東京都|北海道|大阪府|京都府|\p{Script=Han}{2,3}県).+?[市区町村]/u.test(compact)) return false;
  const withoutDates = address.replace(/(?<![\d-])\d{4}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])(?![\d-])/gu, "");
  return !/\d+-\d+-\d+/u.test(withoutDates);
}

export async function embed(
  env: Pick<Env, "SARASHINA_API_KEY">, input: string, task: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY", signal: AbortSignal,
): Promise<number[] | undefined> {
  if (!env.SARASHINA_API_KEY?.trim() || !canSendToSarashina(input)) return;
  let status = 0;
  try {
    signal.throwIfAborted();
    const response = await fetch("https://api.sarashina.ai/v1/embeddings", {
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
