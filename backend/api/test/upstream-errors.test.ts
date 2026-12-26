import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { askStructured } from "../src/ai/openai";
import { calls } from "../src/routes/calls";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PostgREST の失敗", () => {
  it.each([
    { upstream: 401, status: 502, code: "database_unauthorized" },
    { upstream: 403, status: 403, code: "forbidden" },
    { upstream: 404, status: 502, code: "database_error" },
    { upstream: 409, status: 409, code: "conflict" },
    { upstream: 500, status: 502, code: "database_error" },
    { upstream: 503, status: 502, code: "database_error" },
  ])("上流 $upstream を $status $code に変換し、テーブルと元のステータスを記録する", async ({ upstream, status, code }) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = new Db("https://db.example", "", "", () => Promise.resolve(new Response("response detail", { status: upstream })));
    await expect(db.remove("fm_tasks", "title=eq.private")).rejects.toMatchObject({ status, code });
    expect(log.mock.calls).toEqual([["PostgREST", "fm_tasks", upstream]]);
  });

  it("fetch が失敗したら同じエラーが呼び出し元に届き、HTTP 失敗ログは出ない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new TypeError("network unavailable");
    const db = new Db("https://db.example", "", "", () => Promise.reject(failure));
    await expect(db.remove("fm_tasks", "id=eq.private")).rejects.toBe(failure);
    expect(log).not.toHaveBeenCalled();
  });

  it("JavaScript から未知のテーブル名が渡っても識別子をログに含めない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db: { remove(table: string, filter: string): Promise<void> } =
      new Db("https://db.example", "", "", () => Promise.resolve(new Response(null, { status: 404 })));
    await expect(db.remove("fm_tasks/private-id", "id=eq.private")).rejects.toMatchObject({ code: "database_error" });
    expect(log.mock.calls).toEqual([["PostgREST", "unknown", 404]]);
  });
});

describe("OpenAI の失敗", () => {
  const env = { OPENAI_API_KEY: "", OPENAI_MODEL: "test" };
  const request = { name: "test", system: "private prompt", user: "private input", schema: z.object({ title: z.string() }) };

  it.each([
    {
      body: JSON.stringify({ error: { code: "model_not_found", type: "invalid_request_error", message: "private message", param: "private param" } }),
      details: [{ code: "model_not_found", type: "invalid_request_error" }],
    },
    {
      body: JSON.stringify({ error: { code: 123, type: "x".repeat(80) } }),
      details: [{ type: "x".repeat(64) }],
    },
    { body: JSON.stringify({ error: { code: "private message", type: null } }), details: [] },
    { body: "<html>private response</html>", details: [] },
  ])("応答から短いエラー識別子だけを記録する (%#)", async ({ body, details }) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = askStructured(env, request, () => Promise.resolve(new Response(body, { status: 404 })));
    await expect(result).rejects.toMatchObject({ status: 502, code: "model_error" });
    expect(log.mock.calls).toEqual([["OpenAI", "chat_completions", 404, ...details]]);
  });

  it("fetch 例外では model_error を返し、例外の内容を記録しない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = askStructured(env, request, () => Promise.reject(new TypeError("private message")));
    await expect(result).rejects.toMatchObject({ status: 502, code: "model_error" });
    expect(log.mock.calls).toEqual([["OpenAI", "chat_completions", 0, { code: "fetch_failed" }]]);
  });

  it.each(["fetch", "応答本文"])("%s の待機中に期限を超えたら 502 model_error を返す", async (phase) => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const expire = () => {
      const error = new DOMException("model deadline", "TimeoutError");
      controller.abort(error);
      return Promise.reject(error);
    };
    const response = new Response();
    vi.spyOn(response, "json").mockImplementation(expire);
    const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      phase === "fetch" ? expire() : Promise.resolve(response));

    await expect(askStructured(env, request, fetcher)).rejects.toMatchObject({ status: 502, code: "model_error" });
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(fetcher.mock.calls[0]?.[1].signal).toBe(controller.signal);
  });

  it.each([
    "<html>private response</html>",
    JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 5 }) } }] }),
  ])("200 でも出力が不正なら model_output_invalid を返し、理由だけを記録する (%#)", async (body) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = askStructured(env, request, () => Promise.resolve(new Response(body)));
    await expect(result).rejects.toMatchObject({ status: 502, code: "model_output_invalid" });
    expect(log.mock.calls).toEqual([["OpenAI", "chat_completions", 200, { code: "model_output_invalid" }]]);
  });
});

describe("Anthropic の構造化出力", () => {
  const env = { OPENAI_API_KEY: "", OPENAI_MODEL: "test", ANTHROPIC_API_KEY: "test" };
  const schema = z.strictObject({ title: z.string() });
  const request = { name: "sample", system: "指示", user: "入力", schema, provider: "anthropic" as const };
  const tool = { type: "tool_use", name: request.name, input: { title: "見本" } };
  it("指定した道具だけにスキーマを渡し、入力を検証する", async () => {
    const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json({ stop_reason: "tool_use", content: [tool] })));
    await expect(askStructured(env, request, fetcher)).resolves.toEqual(tool.input);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init?.headers).toEqual({ "x-api-key": "test", "anthropic-version": "2023-06-01", "Content-Type": "application/json" });
    if (typeof init?.body !== "string") throw new Error("missing_body");
    expect(JSON.parse(init.body)).toMatchObject({
      model: "claude-opus-5-5", tools: [{ name: request.name, input_schema: z.toJSONSchema(schema) }],
      tool_choice: { type: "tool", name: request.name, disable_parallel_tool_use: true },
    });
  });
  it.each([[{ ...tool, name: "other" }], [{ ...tool, input: { title: 5 } }], [tool, tool]])("不正な出力は拒否し状態番号だけを残す (%#)", async (...content) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetcher = vi.fn(() => Promise.resolve(Response.json({ stop_reason: "tool_use", content })));
    await expect(askStructured(env, request, fetcher)).rejects.toMatchObject({ code: "model_output_invalid" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([["Anthropic", "messages", 200]]);
  });
});

it("通話開始時の ElevenLabs の拒否では上流ステータスだけを記録する", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", () => Promise.resolve(new Response("response detail", { status: 429 })));
  const userId = "0b6f6a52-2a3e-4d5c-9f1a-7c1d2e3f4a5b";
  const profile = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
    morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
  };
  const db = new Db("https://db.example", "", "", (url) =>
    Promise.resolve(Response.json(url.includes("/fm_profiles?") ? [profile] : [])));
  const api = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("db", db);
      c.set("user", { userId, accessToken: "" });
      await next();
    })
    .route("/", calls)
    .onError((error) => { throw error; });
  const request = api.request("/calls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "manual", now: "2026-12-07T09:00:00+09:00", events: [], sleep: [] }),
  }, { TIME_ZONE: "Asia/Tokyo", ELEVENLABS_AGENT_ID: "test" });
  await expect(request).rejects.toMatchObject({ status: 502, code: "voice_service_error" });
  expect(log.mock.calls).toEqual([["ElevenLabs", "conversation_token", 429]]);
});
