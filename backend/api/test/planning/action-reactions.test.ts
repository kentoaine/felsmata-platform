import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import worker from "../../src/index";
import { env as workerEnv } from "../calls/scheduling/ring-support";
import { reactions } from "../../src/routes/reactions";

const body = {
  eventId: crypto.randomUUID(), actionId: crypto.randomUUID(), taskId: crypto.randomUUID(),
  kind: "not_now", reason: "not_feeling", plannedMinutes: 10, at: new Date().toISOString(),
};

function requestBody(init: RequestInit): unknown {
  if (typeof init.body !== "string") throw new Error("JSON のみ受け付けます");
  return JSON.parse(init.body) as unknown;
}

function reactionApi(accepted = true) {
  const requests: { path: string; args: unknown }[] = [];
  const db = new Db("https://example.invalid", "", "", (url, init) => {
    requests.push({ path: new URL(url).pathname, args: requestBody(init) });
    return Promise.resolve(Response.json(accepted));
  });
  const app = new Hono<AppEnv>().use("*", async (c, next) => {
    c.set("db", db);
    await next();
  }).route("/v1", reactions);
  const send = (input: object) => app.request("/v1/recommendations/reactions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  return { requests, send };
}

afterEach(() => { vi.unstubAllGlobals(); });

it.each(["not_now", "started", "lighter"])("行動への反応 %s だけを本人の権限で受け、再送も204にする", async kind => {
  const { send, requests } = reactionApi();
  const reason = kind === "started" ? undefined : body.reason;
  for (let i = 0; i < 2; i++) {
    const response = await send({ ...body, kind, reason });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  }
  expect(requests[0]).toEqual({
    path: "/rest/v1/rpc/fm_record_action_reaction",
    args: { p_event_id: body.eventId, p_action_id: body.actionId, p_task_id: body.taskId, p_kind: kind,
      p_reason: reason ?? null, p_planned_minutes: 10, p_at: body.at },
  });
  expect(requests[1]).toEqual(requests[0]);
});

it("疲れ、座標、場所の名前、範囲外の分数や自由記述を保存しない", async () => {
  const { send, requests } = reactionApi();
  for (const changes of [{ kind: "tired" }, { tiredAt: body.at }, { reason: "free" }, { placeName: "自宅" },
    { latitude: 1 }, { plannedMinutes: 0 }, { plannedMinutes: 181 }, { eventId: "abc" }]) {
    expect((await send({ ...body, ...changes })).status).toBe(400);
  }
  expect(requests).toEqual([]);
});

it("本人の行動が見つからないときは受理しない", async () => {
  expect((await reactionApi(false).send(body)).status).toBe(404);
});

it("定期実行は期限切れの反応の削除に本人の指定を受け取らない", async () => {
  const calls: unknown[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.endsWith("/fm_expire_action_reactions")) calls.push(requestBody(init));
    return Promise.resolve(Response.json([]));
  });
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => { waits.push(promise); } } as ExecutionContext;
  const env = { ...await workerEnv("INDEX"), SUPABASE_URL: "https://db.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "test", ELEVENLABS_AGENT_ID: "",
    TIME_ZONE: "Asia/Tokyo" };
  worker.scheduled({ cron: "*/15 * * * *", scheduledTime: 0, noRetry: () => undefined }, env, ctx);
  await Promise.all(waits);
  expect(calls).toEqual([{}]);
});
