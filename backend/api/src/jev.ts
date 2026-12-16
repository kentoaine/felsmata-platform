import { z } from "zod";
import type { Env } from "./env";
import { logUpstreamStatus } from "./upstream-log";

const MAX_BYTES = 64 * 1024;
interface Question<Choice extends string, State extends z.ZodType> {
  name: string;
  state: State;
  instructions: string;
  criteria: Record<Choice, string>;
}

export function rateBand(rate: number) {
  return rate < 0.5 ? "rarely" : rate < 0.8 ? "sometimes" : "usually";
}

const probability = z.number().min(0).max(1);
const answer = z.strictObject({
  type: z.literal("choice"), choice: z.string(), probabilities: z.record(z.string(), probability), confidence: probability,
});
const result = z.strictObject({
  model: z.string(), answers: z.record(z.string(), answer), usage: z.unknown().optional(),
});

function validatedChoice<C extends string>(value: unknown, model: string, name: string, criteria: Record<C, string>): C | undefined {
  const parsed = result.safeParse(value);
  if (!parsed.success || parsed.data.model !== model) return;
  const selected = parsed.data.answers[name];
  if (!selected || Object.keys(parsed.data.answers).length !== 1) return;
  const { confidence, probabilities } = selected;
  const keys = Object.keys(criteria) as C[];
  const choice = keys.find((key) => key === selected.choice);
  if (!choice || Object.keys(probabilities).length !== keys.length || !keys.every((key) => Object.hasOwn(probabilities, key))) return;
  const values = Object.values(probabilities);
  const top = Math.max(...values);
  const derived = (top - 1 / values.length) / (1 - 1 / values.length);
  if (Math.abs(values.reduce((a, b) => a + b, 0) - 1) > 0.002 || (probabilities[choice] ?? 0) + 0.000001 < top
    || Math.abs(confidence - derived) > 0.01 || confidence < 0.75) return;
  return choice;
}

async function readAnswer(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(MAX_BYTES);
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size))) as unknown;
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array) || size + value.byteLength > MAX_BYTES) return null;
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
}

export async function askChoice<C extends string, S extends z.ZodType>(
  env: Pick<Env, "TYPESAFE_API_KEY" | "JEV_MODEL">,
  question: Question<C, S>,
  features: (signal: AbortSignal) => z.infer<S> | Promise<z.infer<S>>,
): Promise<C | undefined> {
  const model = env.JEV_MODEL ?? "jev-1.13.0";
  if (!env.TYPESAFE_API_KEY?.trim() || !/^jev-\d+\.\d+\.\d+$/u.test(model)) return;
  const signal = AbortSignal.timeout(2500);
  let status = 0;
  try {
    const { name, instructions, criteria } = question;
    const state = question.state.parse(await features(signal));
    signal.throwIfAborted();
    const response = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST", signal, redirect: "error",
      headers: { Authorization: "Bearer " + env.TYPESAFE_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model, state, questions: { [name]: { type: "choice", instructions, criteria } } }),
    });
    status = response.status;
    if (response.ok) {
      const choice = validatedChoice(await readAnswer(response), model, name, criteria);
      signal.throwIfAborted();
      return choice;
    }
    await response.body?.cancel();
  } catch {
    status = signal.aborted ? 0 : status;
  }
  logUpstreamStatus("TypeSafe", "systemone", status);
}
