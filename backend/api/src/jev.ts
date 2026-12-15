import { z } from "zod";
import type { Env } from "./env";
import { logUpstreamStatus } from "./upstream-log";

const MAX_BYTES = 64 * 1024;
const styles = z.enum(["confirm_all", "one_only", "reduce"]);
export type CallStyle = z.infer<typeof styles>;
const count = z.enum(["0", "1-3", "4-7", "8+"]);
const stateSchema = z.strictObject({
  kind: z.enum(["morning", "evening", "checkin", "nudge"]),
  period: z.enum(["morning", "afternoon", "evening", "night"]),
  open_tasks: count,
  due_48h: z.enum(["0", "1", "2+"]),
  focus_blocks: count,
  agreed_today: z.enum(["yes", "no"]),
  on_time_7d: z.enum(["rarely", "sometimes", "usually", "unknown"]),
  plan_load: z.enum(["sparse", "moderate", "full", "unknown"]),
});

const question = {
  type: "choice",
  instructions: "予定とタスクの確認をどう進めるか。朝は順に確認し、詰まっている場合は数を絞る。unknown は判断材料にしない。",
  criteria: {
    confirm_all: "予定とタスクを確かめ、配置の案を順に相談する。",
    one_only: "短く話し、次の1つだけ決める。",
    reduce: "進める数を減らす提案から入る。",
  },
};
const probability = z.number().min(0).max(1);
const answer = z.strictObject({
  type: z.literal("choice"), choice: styles, probabilities: z.record(styles, probability), confidence: probability,
});
const result = z.strictObject({
  model: z.string(), answers: z.strictObject({ style: answer }), usage: z.unknown().optional(),
});

function validatedChoice(value: unknown, model: string): CallStyle | undefined {
  const parsed = result.safeParse(value);
  if (!parsed.success || parsed.data.model !== model) return;
  const { choice, confidence, probabilities } = parsed.data.answers.style;
  const values = Object.values(probabilities);
  const top = Math.max(...values);
  const derived = (top - 1 / values.length) / (1 - 1 / values.length);
  if (Math.abs(values.reduce((a, b) => a + b, 0) - 1) > 0.002 || probabilities[choice] + 0.000001 < top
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

export async function askChoice(
  env: Pick<Env, "TYPESAFE_API_KEY" | "JEV_MODEL">,
  features: (signal: AbortSignal) => Promise<z.infer<typeof stateSchema>>,
): Promise<CallStyle | undefined> {
  const model = env.JEV_MODEL ?? "jev-1.13.0";
  if (!env.TYPESAFE_API_KEY?.trim() || !/^jev-\d+\.\d+\.\d+$/u.test(model)) return;
  const signal = AbortSignal.timeout(2500);
  let status = 0;
  try {
    const state = stateSchema.parse(await features(signal));
    signal.throwIfAborted();
    const response = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST", signal, redirect: "error",
      headers: { Authorization: "Bearer " + env.TYPESAFE_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model, state, questions: { style: question } }),
    });
    status = response.status;
    if (response.ok) {
      const choice = validatedChoice(await readAnswer(response), model);
      signal.throwIfAborted();
      return choice;
    }
    await response.body?.cancel();
  } catch {
    status = signal.aborted ? 0 : status;
  }
  logUpstreamStatus("TypeSafe", "systemone", status);
}
