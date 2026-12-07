import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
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
  ])("上流 $upstream を $status $code に変換し、テーブルと元のステータスを記録する", async ({ upstream, status, code }) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = new Db("https://db.example", "", "", () => Promise.resolve(new Response("response detail", { status: upstream })));
    await expect(db.remove("fm_tasks", "title=eq.private")).rejects.toMatchObject({ status, code });
    expect(log.mock.calls).toEqual([["PostgREST fm_tasks", upstream]]);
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
  expect(log.mock.calls).toEqual([["ElevenLabs", 429]]);
});
