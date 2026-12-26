import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../../../src/ai/ai-consent";
import { ANTHROPIC_CALL_VERSIONS, providerConfig, streamChat, type ChatInput } from "../../../src/calls/brain/call-brain-provider";
import type { Env } from "../../../src/env";
import { delta, sse } from "./call-brain-sse";
import { env } from "../scheduling/ring-support";

const input: ChatInput = {
  instructions: "固定", prepared: "開始時", lines: [{ role: "user", content: "今回" }],
  exchanges: [], systems: ["end_call"], allowTools: true,
};
const bindings = { ...await env("CALL", ""), OPENAI_API_KEY: crypto.randomUUID(), OPENAI_MODEL: "existing-model" };
afterEach(() => { vi.restoreAllMocks(); });

async function collect(config: Env, data = input, attempt = 0, version?: string) {
  const parts = [];
  for await (const part of streamChat(config, data, attempt, new AbortController().signal, version)) parts.push(part);
  return parts;
}

it("既定は既存の OpenAI の設定を使い、通話用の予備は指定された場合だけ選ぶ", () => {
  expect(providerConfig(bindings)).toEqual({ claude: false, models: ["existing-model"] });
  expect(providerConfig({ ...bindings, CALL_BRAIN_MODEL: "", CALL_BRAIN_FALLBACK_MODEL: " " })?.models).toEqual(["existing-model"]);
  expect(providerConfig({ ...bindings, OPENAI_MODEL: "" })).toBeUndefined();
  expect(providerConfig({ ...bindings, CALL_BRAIN_MODEL: "fast", CALL_BRAIN_FALLBACK_MODEL: "fast" })?.models).toEqual(["fast"]);
  expect(providerConfig({ ...bindings, CALL_BRAIN_PROVIDER: "anthropic", ANTHROPIC_API_KEY: crypto.randomUUID() })?.models)
    .toEqual(["existing-model"]);
});

it.each([undefined, "old", AI_CONSENT_VERSION])("未許可の版では設定と予備があっても通話をAnthropicへ送らない %s", async version => {
  const config = { ...bindings, CALL_BRAIN_PROVIDER: "anthropic", ANTHROPIC_API_KEY: crypto.randomUUID(),
    CALL_BRAIN_MODEL: "not-authorized", CALL_BRAIN_FALLBACK_MODEL: "not-authorized-alt" };
  const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([delta("そっか。"), "[DONE]"]));
  await collect(config, input, 0, version);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/chat/completions");
  const body = z.string().parse(request.mock.calls[0]?.[1]?.body);
  expect(JSON.parse(body)).toMatchObject({ model: "existing-model", store: false });
  expect(body).not.toContain(AI_CONSENT_VERSION);
  expect(providerConfig(config, version)).toEqual({ claude: false, models: ["existing-model"] });
  expect(providerConfig({ ...config, OPENAI_API_KEY: "" }, version)).toBeUndefined();
  expect(providerConfig({ ...config, OPENAI_MODEL: "" }, version)).toBeUndefined();
});

it("可変のデータは固定の指示と分け、文字の途中で割れた UTF-8 を復元する", async () => {
  const requests: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((url, options) => {
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    requests.push(JSON.parse(z.string().parse(options?.body)));
    return Promise.resolve(sse([delta("そうなんや。"), { choices: [], usage: { prompt_tokens_details: { cached_tokens: 64 } } }, "[DONE]"], true));
  });
  expect(await collect(bindings)).toEqual([{ type: "text", text: "そうなんや。" }, { type: "cache", tokens: 64 }]);
  await collect({ ...bindings, CALL_BRAIN_FALLBACK_MODEL: "explicit-alternate" }, { ...input, allowTools: false }, 1);
  const request = z.object({ tools: z.array(z.object({ function: z.object({ name: z.string() }) })) }).parse(requests[0]);
  expect(request.tools.map(t => t.function.name)).toEqual(["recall", "try_plan", "propose", "end_call"]);
  expect(requests[0]).toMatchObject({
    model: "existing-model", store: false, stream: true, parallel_tool_calls: false,
    messages: [{ role: "system", content: "固定" }, { role: "user", content: "開始時" }, ...input.lines],
  });
  expect(requests[1]).toMatchObject({ model: "explicit-alternate", tool_choice: "none" });
});

it("通話の送信を許可した版で同意した場合だけ Anthropic Messages の道具を変換する", async () => {
  expect(ANTHROPIC_CALL_VERSIONS).toEqual([]);
  vi.spyOn(ANTHROPIC_CALL_VERSIONS, "includes").mockImplementation(version => version === AI_CONSENT_VERSION);
  const configured = { ...bindings, CALL_BRAIN_PROVIDER: "anthropic", ANTHROPIC_API_KEY: crypto.randomUUID(),
    CALL_BRAIN_MODEL: "primary", CALL_BRAIN_FALLBACK_MODEL: "alternative" };
  expect(providerConfig({ ...bindings, CALL_BRAIN_PROVIDER: "anthropic" }, AI_CONSENT_VERSION)).toBeUndefined();
  expect(providerConfig({ ...configured, CALL_BRAIN_PROVIDER: "invalid" })).toBeUndefined();
  expect(providerConfig(configured, "old")?.claude).toBe(false);
  expect(providerConfig(configured)?.claude).toBe(false);
  expect(providerConfig(configured, AI_CONSENT_VERSION)).toEqual({ claude: true, models: ["primary", "alternative"] });
  expect(providerConfig({ ...bindings, CALL_BRAIN_PROVIDER: "anthropic", ANTHROPIC_API_KEY: crypto.randomUUID() }, AI_CONSENT_VERSION)?.models)
    .toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
  const call = { name: "recall", id: "lookup", arguments: '{"query":"図"}' };
  const messages = [...input.lines,
    { role: "assistant", content: [{ type: "tool_use", name: "recall", id: "lookup", input: { query: "図" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "lookup", content: "{}" }] },
  ];
  vi.spyOn(globalThis, "fetch").mockImplementation((url, options) => {
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(z.string().parse(options?.body))).toMatchObject({
      model: "alternative", system: "固定", messages: [{ role: "user", content: "開始時" }, ...messages],
    });
    return Promise.resolve(sse([
      { type: "message_start", message: { usage: { cache_read_input_tokens: 32 } } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "suggest", name: "propose" } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{}" } },
      { type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" },
    ]));
  });
  expect(await collect(configured, { ...input, exchanges: [{ call, result: {} }] }, 1, AI_CONSENT_VERSION)).toEqual([
    { type: "cache", tokens: 32 }, { type: "tool", index: 0, id: "suggest", name: "propose" },
    { type: "tool", index: 0, args: "{}" },
  ]);
});

it("Workers の manual で転送先を追わず、転送の本文も話さない", async () => {
  const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(sse([delta("続き"), "[DONE]"]).body, { status: 307, headers: { Location: "https://other.invalid" } }),
  );
  await expect(collect(bindings)).rejects.toThrow("model_error");
  expect(request).toHaveBeenCalledExactlyOnceWith("https://api.openai.com/v1/chat/completions", expect.objectContaining({ redirect: "manual" }));
});

it("終端を欠いたストリームと長さによる中断は完了として扱わない", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(sse([delta("途中")]))
    .mockResolvedValueOnce(sse([{ choices: [{ delta: {}, finish_reason: "length" }] }, "[DONE]"]));
  await expect(collect(bindings)).rejects.toThrow("model_error");
  await expect(collect(bindings)).rejects.toThrow("model_error");
});
