import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { tasks } from "../src/routes/tasks";

function endpoint(rows: object[] = []) {
  const fetcher = vi.fn(() => Promise.resolve(Response.json(rows)));
  const db = new Db("https://example.invalid", "", "", fetcher);
  const app = new Hono<AppEnv>()
    .use(async (c, next) => { c.set("db", db); await next(); })
    .route("/v1", tasks);
  return { get: (query = "") => app.request(`/v1/tasks/actuals${query}`), fetcher };
}

describe("GET /v1/tasks/actuals", () => {
  it.each([1, 200])("limit=%i を RPC に渡してタスクの標本を返す", async (limit) => {
    const taskId = "00000000-0000-4000-8000-000000000001";
    const completedAt = "2026-12-07T09:25:00+09:00";
    const { get, fetcher } = endpoint([{
      task_id: taskId, estimated_minutes: 20, actual_minutes: 17, sessions: 2, completed_at: completedAt,
    }]);
    const response = await get(`?limit=${String(limit)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      actuals: [{ taskId, estimatedMinutes: 20, actualMinutes: 17, sessions: 2, completedAt }],
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "https://example.invalid/rest/v1/rpc/fm_task_actuals",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ p_limit: limit }) }),
    );
  });

  it("limit 省略時は 50 件を指定し、標本がなければ空配列を返す", async () => {
    const { get, fetcher } = endpoint();
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ actuals: [] });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "https://example.invalid/rest/v1/rpc/fm_task_actuals",
      expect.objectContaining({ body: JSON.stringify({ p_limit: 50 }) }),
    );
  });

  it.each(["", "0", "201", "-1", "1.5", "abc", "1&limit=2"])("limit=%s は RPC を呼ばず 400 を返す", async (limit) => {
    const { get, fetcher } = endpoint();
    expect((await get(`?limit=${limit}`)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
