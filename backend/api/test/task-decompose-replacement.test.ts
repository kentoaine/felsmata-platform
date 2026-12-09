import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { HttpError } from "../src/http";
import type { StepRow, TaskWithSteps } from "../src/models";
import { tasks } from "../src/routes/tasks";
import { fakeReplaceTaskSteps } from "./fake-replace-task-steps";

const taskId = "11111111-1111-4111-8111-111111111111";
const now = "2026-12-09T08:00:00Z";
const result = {
  goal: "資料を共有する", load: "light",
  steps: [{ title: "見出しを書く", minutes: 10 }, { title: "本文を書く", minutes: 25 }],
};

function step(position: number, doneAt: string | null): StepRow {
  return { id: crypto.randomUUID(), task_id: taskId, title: "元の歩", position, minutes: 25, done_at: doneAt };
}

function setup(original: StepRow[], decomposeFailed = true) {
  const task: TaskWithSteps = {
    id: taskId, title: "発表資料", goal: "", load: "normal", status: "open", source: "call",
    category_id: null, due_at: null, created_at: now, completed_at: null,
    fm_task_steps: [...original], decompose_failed: decomposeFailed,
  };
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/fm_memories")) return Promise.resolve(Response.json([]));
    if (pathname.endsWith("/fm_tasks") && init.method === "GET") {
      return Promise.resolve(Response.json([task]));
    }
    if (pathname.endsWith("/rpc/fm_replace_task_steps") && init.method === "POST") {
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
      return Promise.resolve(Response.json(fakeReplaceTaskSteps([task], body)));
    }
    throw new Error("unexpected database request");
  });
  const model = vi.fn(() => Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] }));
  vi.stubGlobal("fetch", model);
  const api = new Hono<AppEnv>().use(async (c, next) => {
    c.set("db", db);
    await next();
  }).route("/", tasks).onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
    throw error;
  });
  return { task, db, model, decompose: () => api.request(`/tasks/${taskId}/decompose`, { method: "POST" }, {}) };
}

afterEach(() => vi.unstubAllGlobals());

describe("POST /tasks/:id/decompose", () => {
  it.each([true, false])("置き換え RPC の失敗時は元の歩と失敗フラグ (%s) を保つ", async (flag) => {
    const original = [step(0, now), step(1, null)];
    const { db, task, decompose } = setup(original, flag);
    vi.spyOn(db, "rpc").mockRejectedValueOnce(new HttpError(502, "database_error"));
    const response = await decompose();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "database_error" });
    expect(task.fm_task_steps).toEqual(original);
    expect(task.decompose_failed).toBe(flag);
  });

  it("置き換え RPC が0行を返したら task_not_found を返す", async () => {
    const { db, decompose } = setup([]);
    vi.spyOn(db, "rpc").mockResolvedValueOnce([]);
    const response = await decompose();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "task_not_found" });
  });

  it("完了した歩を保ち、その位置に続けて新しい歩を並べて失敗フラグを戻す", async () => {
    const done = step(7, now);
    const { decompose } = setup([done, step(1, null), step(2, null)]);
    const response = await decompose();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      decompose_failed: false, goal: result.goal, load: result.load,
      fm_task_steps: [done, ...result.steps.map((row, index) => ({ ...row, position: index + 8 }))],
    });
  });

  it("モデルの応答を待つ間に完了した歩は削除しない", async () => {
    const finishing = step(0, null);
    const { model, task, decompose } = setup([finishing, step(1, null)]);
    model.mockImplementationOnce(() => {
      finishing.done_at = now;
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    });
    expect((await decompose()).status).toBe(200);
    expect(task.fm_task_steps).toContainEqual(finishing);
  });

  it("モデルの長いタイトルとゴールを上限まで切り詰め、1回の RPC に渡す", async () => {
    const { db, model, decompose } = setup([]);
    const rpc = vi.spyOn(db, "rpc");
    const answer = { goal: "目".repeat(201), load: "heavy", steps: [{ title: "歩".repeat(121), minutes: 5 }] };
    model.mockReturnValueOnce(Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
    expect((await decompose()).status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]?.slice(0, 2)).toEqual(["fm_replace_task_steps", {
      p_task_id: taskId, p_steps: [{ title: "歩".repeat(120), minutes: 5 }], p_goal: "目".repeat(200), p_load: "heavy",
    }]);
  });
});
