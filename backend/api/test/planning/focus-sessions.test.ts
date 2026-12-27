import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import { HttpError } from "../../src/http";
import { focusSessions } from "../../src/routes/focus-sessions";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";

const taskId = "00000000-0000-4000-8000-000000000001";
const stepId = "00000000-0000-4000-8000-000000000002";
const sessionId = "00000000-0000-4000-8000-000000000003";
const startedAt = "2026-12-07T09:00:00+09:00";
const endedAt = "2026-12-07T09:25:00+09:00";
const started = { taskId, plannedMinutes: 25, startedAt, completed: false };

function endpoint(visibleTask = true) {
  const writes: unknown[] = [];
  const fetcher = vi.fn((url: string, init: RequestInit) => {
    if (new URL(url).pathname === "/rest/v1/fm_group_task_links") return Promise.resolve(Response.json([]));
    expect(init.method).toBe("POST");
    if (typeof init.body !== "string") throw new Error("expected JSON body");
    const body: unknown = JSON.parse(init.body);
    if (new URL(url).pathname === "/rest/v1/rpc/fm_set_focus_place") {
      writes.push({ place: body });
      return Promise.resolve(Response.json(null));
    }
    const withReason = typeof body === "object" && body !== null && "p_end_reason" in body;
    expect(new URL(url).pathname).toBe(withReason ? "/rest/v1/rpc/fm_finish_focus_session" : "/rest/v1/rpc/fm_upsert_focus_session");
    writes.push(body);
    return Promise.resolve(Response.json(visibleTask ? [{ id: sessionId }] : []));
  });
  const db = new Db("https://example.invalid", "", "", fetcher);
  const scheduler = fakeScheduler();
  const app = new Hono<AppEnv>()
    .use(async (c, next) => { c.set("db", db); c.set("user", { userId: "user-1", accessToken: "" }); await next(); })
    .route("/v1", focusSessions)
    .onError((error, c) => error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.body(null, 500));
  const post = (body: object) => app.request("/v1/focus-sessions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, scheduler.bindings);
  return { post, fetcher, writes, scheduler };
}

describe("POST /v1/focus-sessions", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(startedAt)); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([{ label: "完了", completed: true }, { label: "中断", completed: false }])(
    "開始と$label は同じ startedAt で upsert し、同じ id を返す", async ({ completed }) => {
      const { post, writes } = endpoint();
      const start = await post(started);
      vi.setSystemTime(new Date(endedAt));
      const end = await post({ ...started, stepId, endedAt, completed, pausedSeconds: 120 });
      for (const response of [start, end]) {
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ id: sessionId });
      }
      const fields = { p_task_id: taskId, p_planned_minutes: 25, p_started_at: startedAt };
      expect(writes).toEqual([
        { ...fields, p_step_id: null, p_ended_at: null, p_completed: false, p_paused_seconds: null },
        { ...fields, p_step_id: stepId, p_ended_at: endedAt, p_completed: completed, p_paused_seconds: 120 },
      ]);
    },
  );

  it("始めたときの場所を種類だけで記録し、座標は受け付けない", async () => {
    const { post, writes } = endpoint();
    const response = await post({ ...started, place: { kind: "other", name: "図書館" } });
    expect(response.status).toBe(201);
    expect(writes.at(-1)).toEqual({ place: { p_session_id: sessionId, p_place_kind: "other", p_place_name: null } });
    await post({ ...started, place: { kind: "home" } });
    expect(writes.at(-1)).toEqual({ place: { p_session_id: sessionId, p_place_kind: "home", p_place_name: null } });
    const before = writes.length;
    for (const place of [{ kind: "home", latitude: 35.6, longitude: 139.7 }, { kind: "other", name: "35.68,139.76" }, { kind: "cafe" }]) {
      expect((await post({ ...started, place })).status).toBe(400);
    }
    expect(writes).toHaveLength(before);
  });

  it("旧形式で長さを省略したときは25分として記録する", async () => {
    const { post, writes } = endpoint();
    expect((await post({ taskId, stepId, startedAt, completed: false })).status).toBe(201);
    expect(writes).toMatchObject([{ p_planned_minutes: 25 }]);
  });

  it("旧形式でも着信の予定に開始と終了を分けて知らせる", async () => {
    const { post, scheduler } = endpoint();
    await post(started);
    vi.setSystemTime(new Date(endedAt));
    await post({ ...started, endedAt, completed: true });
    expect(scheduler.focusStarts).toEqual([Date.parse(startedAt)]);
    expect(scheduler.focusEnds).toEqual([{ at: Date.parse(startedAt), endedAt: Date.parse(endedAt) }]);
  });

  it.each(["timer_done", "action_done", "stopped", "abandoned"])(
    "行動の集中を %s で閉じ、25分を超える実働と休止秒を丸めずに渡す", async endReason => {
      const { post, writes, scheduler } = endpoint();
      const input = { taskId, nodeId: stepId, startedAt };
      const start = await post(input);
      const end = "2026-12-07T09:37:00+09:00";
      vi.setSystemTime(new Date(end));
      const finish = await post({
        ...input, endedAt: end, endReason, pausedSeconds: 120,
        kind: "report", phaseKey: "other", goalIds: [taskId], actualSeconds: 99,
      });
      for (const response of [start, finish]) {
        expect(response.status).toBe(201);
        expect(await response.json()).toEqual({ id: sessionId });
      }
      const common = { p_task_id: taskId, p_step_id: stepId, p_planned_minutes: 25, p_started_at: startedAt };
      expect(writes).toEqual([
        { ...common, p_ended_at: null, p_completed: false, p_paused_seconds: null },
        { ...common, p_ended_at: end, p_completed: endReason === "action_done", p_paused_seconds: 120, p_end_reason: endReason },
      ]);
      expect(scheduler.focusStarts).toEqual([Date.parse(startedAt)]);
      expect(scheduler.focusEnds).toEqual([{ at: Date.parse(startedAt), actionId: stepId, endedAt: Date.parse(end) }]);
    },
  );

  it("旧 stepId と新 nodeId が同じ行動なら併記でき、終了理由を優先する", async () => {
    const { post, writes } = endpoint();
    const uuid = "a0000000-0000-4000-8000-000000000002";
    const result = await post({ ...started, stepId: uuid, nodeId: uuid.toUpperCase(), completed: true, endedAt, endReason: "timer_done" });
    expect(result.status).toBe(201);
    expect(writes).toMatchObject([{ p_step_id: uuid, p_completed: false, p_end_reason: "timer_done" }]);
  });

  it("旧形式の1〜50分を全て受け取り、予定分数をそのまま保存する", async () => {
    const { post, writes } = endpoint();
    for (let plannedMinutes = 1; plannedMinutes <= 50; plannedMinutes++) {
      expect((await post({ ...started, plannedMinutes })).status).toBe(201);
      expect(writes.at(-1)).toMatchObject({ p_planned_minutes: plannedMinutes });
    }
  });

  it("分割しない51〜180分の行動を同じ長さで開始・終了でき、休止秒は別に渡す", async () => {
    const { post, writes } = endpoint();
    for (let plannedMinutes = 51; plannedMinutes <= 180; plannedMinutes++) {
      vi.setSystemTime(new Date(startedAt));
      const input = { taskId, nodeId: stepId, startedAt, plannedMinutes };
      expect((await post(input)).status).toBe(201);
      const end = new Date(Date.parse(startedAt) + (plannedMinutes + 5) * 60_000);
      vi.setSystemTime(end);
      expect((await post({ ...input, endedAt: end.toISOString(), endReason: "action_done", pausedSeconds: 300 })).status).toBe(201);
      expect(writes.slice(-2)).toMatchObject([
        { p_planned_minutes: plannedMinutes, p_ended_at: null },
        { p_planned_minutes: plannedMinutes, p_ended_at: end.toISOString(), p_paused_seconds: 300, p_completed: true },
      ]);
    }
  });

  it("見えない行動・ゴールには集中の開始を記録しない", async () => {
    const { post, scheduler } = endpoint(false);
    expect((await post({ taskId, nodeId: stepId, startedAt })).status).toBe(404);
    expect(scheduler.focusStarts).toEqual([]);
    expect((await post({ taskId, nodeId: stepId, startedAt, endedAt, endReason: "action_done" })).status).toBe(404);
    expect(scheduler.focusEnds).toEqual([]);
  });

  it.each([
    { nodeId: stepId, stepId: taskId }, { nodeId: "invalid" }, { nodeId: stepId, endedAt },
    { nodeId: stepId, endReason: "stopped" }, { endedAt, endReason: "action_done" },
    { nodeId: stepId, endedAt, endReason: "completed" }, { nodeId: stepId, endedAt, endReason: "invalid" },
  ])("行動と終了理由が矛盾する入力 %j は書き込まない", async fields => {
    const { post, fetcher } = endpoint();
    expect((await post({ ...started, ...fields })).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { pause: {}, expected: null },
    { pause: { pausedSeconds: 0 }, expected: 0 },
    { pause: { pausedSeconds: 1500 }, expected: 1500 },
  ])("終了時の一時停止秒 $pause を RPC に渡す", async ({ pause, expected }) => {
    const { post, writes } = endpoint();
    expect((await post({ ...started, endedAt, completed: true, ...pause })).status).toBe(201);
    expect(writes).toMatchObject([{ p_paused_seconds: expected }]);
  });

  it.each([
    { endedAt: "2026-12-07T00:00:01.0001Z", status: 400 },
    { endedAt: "2026-12-07T00:00:01.000900Z", status: 201 },
  ])("ミリ秒未満を含む終了時刻 $endedAt でも一時停止1秒の上限を確かめる", async ({ endedAt, status }) => {
    const { post } = endpoint();
    const response = await post({ ...started, startedAt: "2026-12-07T00:00:00.000900Z", endedAt, pausedSeconds: 1 });
    expect(response.status).toBe(status);
  });

  it.each([
    { startedAt: "2026-12-06T00:00:00Z", endedAt: "2026-12-06T04:00:00Z" },
    { startedAt: "2026-12-07T00:05:00Z", endedAt: "2026-12-07T00:05:00Z" },
  ])("時刻の許容範囲の境界 %j を受け付ける", async (times) => {
    const { post } = endpoint();
    expect((await post({ ...started, ...times, completed: true })).status).toBe(201);
  });

  it.each([
    { taskId: "invalid" }, { stepId: "invalid" }, { plannedMinutes: 0 }, { plannedMinutes: 181 },
    { plannedMinutes: 1.5 }, { startedAt: "09:00" }, { endedAt: "09:25" },
    { endedAt: "2026-12-06T23:59:59Z" }, { completed: "false" }, { completed: true },
    { startedAt: "2026-12-05T23:59:59Z" }, { startedAt: "2026-12-07T00:05:01Z" },
    { endedAt: "2026-12-07T04:00:01Z" },
    { pausedSeconds: -1 }, { pausedSeconds: 0.5 }, { pausedSeconds: 1501, endedAt },
  ])("無効な入力 %j は保存しない", async (change) => {
    const { post, fetcher } = endpoint();
    expect((await post({ ...started, ...change })).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("本人に見えるタスクとステップの組み合わせだけを受け付ける", async () => {
    const { post, fetcher } = endpoint(false);
    expect((await post({ ...started, stepId })).status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
