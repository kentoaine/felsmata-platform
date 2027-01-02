import { z } from "zod";
import type { Env } from "../env";
import { readLimitedJson } from "../http";
import { logUpstreamStatus } from "../upstream-log";

interface ChoicePrompt<Choice extends string> {
  instructions: string;
  criteria: Record<Choice, string>;
}
interface Question<C extends string, S extends z.ZodType> extends ChoicePrompt<C> {
  name: string;
  state: S;
  onConfidence?: (confidence: number) => void;
}
interface Questions<C extends string, S extends z.ZodType> {
  state: S;
  questions: Record<string, ChoicePrompt<C>>;
  timeoutMs: number;
  onRequest?: () => void;
  /** 全回答の形式・確率を検証後、選択に必要な信頼度に届かない場合も観測する。 */
  onProbabilities?: (values: Record<string, Record<string, number>>) => void;
}
type JevEnv = Pick<Env, "TYPESAFE_API_KEY" | "JEV_MODEL">;
type Features<S extends z.ZodType> = (signal: AbortSignal) => z.infer<S> | Promise<z.infer<S>>;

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

function validatedChoice<C extends string>(selected: z.infer<typeof answer>, criteria: Record<C, string>): C | undefined {
  const { confidence, probabilities } = selected;
  const keys = Object.keys(criteria) as C[];
  const choice = keys.find((key) => key === selected.choice);
  if (!choice || Object.keys(probabilities).length !== keys.length || !keys.every((key) => Object.hasOwn(probabilities, key))) return;
  const values = Object.values(probabilities);
  const top = Math.max(...values);
  const derived = (top - 1 / values.length) / (1 - 1 / values.length);
  if (Math.abs(values.reduce((a, b) => a + b, 0) - 1) > 0.002 || (probabilities[choice] ?? 0) + 0.000001 < top
    || Math.abs(confidence - derived) > 0.01) return;
  return choice;
}

export function askChoice<C extends string, S extends z.ZodType>(
  env: JevEnv, question: Question<C, S>, features: Features<S>,
): Promise<C | undefined>;
export function askChoice<C extends string, S extends z.ZodType>(
  env: JevEnv, question: Questions<C, S>, features: Features<S>,
): Promise<Record<string, C> | undefined>;
export async function askChoice<C extends string, S extends z.ZodType>(
  env: JevEnv, question: Question<C, S> | Questions<C, S>, features: Features<S>,
): Promise<C | Record<string, C> | undefined> {
  const model = env.JEV_MODEL ?? "jev-1.13.0";
  if (!env.TYPESAFE_API_KEY?.trim() || !/^jev-\d+\.\d+\.\d+$/u.test(model)) return;
  const signal = AbortSignal.timeout("timeoutMs" in question ? question.timeoutMs : 2500);
  let status = 0;
  try {
    const prompts = "questions" in question ? question.questions : { [question.name]: question };
    const questions = Object.fromEntries(Object.entries(prompts).map(([name, { instructions, criteria }]) =>
      [name, { type: "choice", instructions, criteria }]));
    const state = question.state.parse(await features(signal));
    signal.throwIfAborted();
    if ("questions" in question) question.onRequest?.();
    const response = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST", signal, redirect: "manual",
      headers: { Authorization: "Bearer " + env.TYPESAFE_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model, state, questions }),
    });
    status = response.status;
    if (response.ok) {
      const parsed = result.safeParse(await readLimitedJson(response));
      signal.throwIfAborted();
      if (!parsed.success || parsed.data.model !== model) return;
      const { answers } = parsed.data;
      if (Object.keys(answers).length !== Object.keys(prompts).length) return;
      const choices: Record<string, C> = {};
      for (const [name, { criteria }] of Object.entries(prompts)) {
        const selected = answers[name];
        const choice = selected && validatedChoice(selected, criteria);
        if (!choice) return;
        choices[name] = choice;
      }
      if ("questions" in question) {
        question.onProbabilities?.(Object.fromEntries(Object.entries(answers).map(([name, a]) => [name, a.probabilities])));
      }
      if (Object.values(answers).some(a => a.confidence < 0.75)) return;
      if ("name" in question) {
        const selected = answers[question.name];
        if (selected) question.onConfidence?.(selected.confidence);
        return choices[question.name];
      }
      return choices;
    }
    await response.body?.cancel();
  } catch {
    status = signal.aborted ? 0 : status;
  }
  logUpstreamStatus("TypeSafe", "systemone", status);
}
