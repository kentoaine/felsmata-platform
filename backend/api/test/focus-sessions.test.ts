import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { HttpError } from "../src/http";
import { focusSessions } from "../src/routes/focus-sessions";

const taskId = "00000000-0000-4000-8000-000000000001";
const stepId = "00000000-0000-4000-8000-000000000002";
const sessionId = "00000000-0000-4000-8000-000000000003";
const startedAt = "2026-12-07T09:00:00+09:00";
const endedAt = "2026-12-07T09:25:00+09:00";
const started = { taskId, plannedMinutes: 25, startedAt, completed: false };

function endpoint(visibleTask = true) {
  const fetcher = vi.fn((url: string, init: RequestInit) => {
    if (init.method === "GET" && new URL(url).pathname.endsWith("/fm_tasks")) {
      return Promise.resolve(Response.json(visibleTask ? [{ id: taskId }] : []));
    }
    return Promise.resolve(Response.json([{ id: sessionId, started_at: startedAt }]));
  });
  const db = new Db("https://example.invalid", "", "", fetcher);
  const app = new Hono<AppEnv>()
    .use(async (c, next) => { c.set("db", db); await next(); })
    .route("/v1", focusSessions)
    .onError((error, c) => error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.body(null, 500));
  const post = (body: object) => app.request("/v1/focus-sessions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { post, fetcher };
}

describe("POST /v1/focus-sessions", () => {
  it.each([
    { label: "開始", input: started, step: null, end: null, completed: false },
    { label: "完了", input: { ...started, stepId, endedAt, completed: true }, step: stepId, end: endedAt, completed: true },
    { label: "中断", input: { ...started, stepId, endedAt }, step: stepId, end: endedAt, completed: false },
  ])("$label の行を1件作り、idだけを返す", async ({ input, step, end, completed }) => {
    const { post, fetcher } = endpoint();
    const response = await post(input);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: sessionId });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [selection, insert] = fetcher.mock.calls;
    if (!selection || !insert) throw new Error("expected lookup and insert");
    const query = new URL(selection[0]).searchParams;
    expect(query.get("id")).toBe(`eq.${taskId}`);
    expect(query.get("select")).toBe(step ? "id,fm_task_steps!inner(id)" : "id");
    expect(query.get("fm_task_steps.id")).toBe(step ? `eq.${step}` : null);
    expect(insert[0]).toContain("/fm_focus_sessions?");
    expect(insert[1].method).toBe("POST");
    const body = insert[1].body;
    if (typeof body !== "string") throw new Error("expected JSON body");
    expect(JSON.parse(body)).toEqual({
      task_id: taskId, step_id: step, planned_minutes: 25, started_at: startedAt, ended_at: end, completed,
    });
  });

  it.each([
    { taskId: "invalid" }, { stepId: "invalid" }, { plannedMinutes: 0 }, { plannedMinutes: 26 },
    { plannedMinutes: 1.5 }, { startedAt: "09:00" }, { endedAt: "09:25" },
    { endedAt: "2026-12-06T23:59:59Z" }, { completed: "false" },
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
