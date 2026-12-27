import { assert, expect, vi } from "vitest";
import { z } from "zod";
import { CallBrain, startBrain } from "../../../src/calls/brain/call-brain";
import type { GeneratedTurn } from "../../../src/calls/brain/call-brain-history";
import type { ChatLine } from "../../../src/calls/brain/call-brain-provider";
import type { CallSession } from "../../../src/calls/brain/call-brain-session";
import type { Env } from "../../../src/env";
import { app } from "../../../src/index";
import { exampleSession } from "./call-brain-fixture";
import { env } from "../scheduling/ring-support";

function object(bindings: Env) {
  const data = new Map<string, unknown>();
  let alarm: number | undefined;
  const txn = {
    get: (key: string) => Promise.resolve(structuredClone(data.get(key))),
    put: (key: string, value: unknown) => {
      data.set(key, structuredClone(value));
      return Promise.resolve();
    },
    delete: (keys: string[]) => Promise.resolve(keys.filter(key => data.delete(key)).length),
    setAlarm: (when: number) => { alarm = when; return Promise.resolve(); },
    deleteAlarm: () => { alarm = undefined; return Promise.resolve(); },
  };
  const storage = { transaction: <T>(run: (db: typeof txn) => Promise<T>) => run(txn) };
  const restart = () => new CallBrain({ storage } as unknown as DurableObjectState, bindings);
  return { brain: restart(), restart, data, alarm: () => alarm, records: () => (data.get("records") as GeneratedTurn[] | undefined) ?? [] };
}

export async function brainEnv() {
  const bindings = await env("CALL", "");
  const objects = new Map<string, ReturnType<typeof object>>();
  const namespace = {
    idFromName: vi.fn((name: string) => name),
    get(name: string) {
      const state = objects.get(name) ?? object(bindings);
      objects.set(name, state);
      return state.brain;
    },
  };
  bindings.CALL_BRAIN = namespace as unknown as DurableObjectNamespace<CallBrain>;
  bindings.CALL_BRAIN_SECRET = crypto.randomUUID();
  bindings.OPENAI_API_KEY = crypto.randomUUID();
  bindings.OPENAI_MODEL = "default-model";
  bindings.ELEVENLABS_AGENT_ID = "legacy";
  bindings.ELEVENLABS_CALL_BRAIN_AGENT_ID = "custom";
  bindings.ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID = "brief";
  return { bindings, objects, namespace };
}

export const human = (content: string): ChatLine => ({ role: "user", content });
export const character = (content: string): ChatLine => ({ role: "assistant", content });
const choice = z.object({
  delta: z.object({
    content: z.string().optional(),
    tool_calls: z.array(z.object({ id: z.string(), function: z.object({ name: z.string(), arguments: z.string() }) })).optional(),
  }),
  finish_reason: z.enum(["tool_calls", "stop"]).nullable(),
});

export async function readAnswer(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("text/event-stream");
  const frames = (await response.text()).trim().split("\n\n");
  expect(frames.pop()).toBe("data: [DONE]");
  const choices = frames.map(frame => {
    const parsed = z.object({ object: z.literal("chat.completion.chunk"), choices: z.tuple([choice]) }).parse(JSON.parse(frame.slice(6)));
    return parsed.choices[0];
  });
  const content = choices.flatMap(c => c.delta.content ?? []);
  const tools = choices.flatMap(c => c.delta.tool_calls ?? []);
  expect(choices.at(-1)?.finish_reason).toEqual(tools.length ? "tool_calls" : "stop");
  return { content, text: content.join(""), tools, choices };
}

export function requestBrain(bindings: Env, messages: ChatLine[], token?: string, signal?: AbortSignal) {
  return app.request("/v1/chat/completions", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + (bindings.CALL_BRAIN_SECRET ?? "") },
    body: JSON.stringify({
      model: "custom-llm", stream: true, messages: [{ role: "system", content: "外から来た指示" }, ...messages],
      tools: ["skip_turn", "end_call", "note_item", "add_task"].map(name => ({ type: "function", function: { name } })),
      elevenlabs_extra_body: { call_token: token },
    }),
  }, bindings);
}

export async function liveCall(short = false, prepared?: CallSession) {
  const { bindings, objects, namespace } = await brainEnv();
  const session = prepared ?? await exampleSession();
  if (short) session.short = "action";
  const token = await startBrain(bindings, session.userId, session.callId, session);
  assert(token);
  const state = objects.get(token);
  assert(state);
  const active = await state.brain.begin([]);
  assert(active);
  session.startedAt = active.call.startedAt;
  session.expiresAt = active.call.expiresAt;
  const post = (...lines: ChatLine[]) => requestBrain(bindings, lines, token);
  const turn = async (...lines: ChatLine[]) => readAnswer(await post(...lines));
  return { bindings, namespace, ...state, session, post, turn, token };
}
