import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { HttpError } from "../src/http";
import { stepRow, taskRow, type StepRow, type TaskWithSteps } from "../src/models";
import { tasks } from "../src/routes/tasks";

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
    const { pathname, searchParams } = new URL(url);
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (pathname.endsWith("/fm_memories")) return Promise.resolve(Response.json([]));
    if (pathname.endsWith("/fm_tasks")) {
      if (init.method === "PATCH") Object.assign(task, taskRow.partial().parse(body));
      return Promise.resolve(Response.json([task]));
    }
    if (pathname.endsWith("/fm_task_steps") && init.method === "POST") {
      const rows = stepRow.omit({ id: true, done_at: true }).array().parse(body)
        .map((row) => ({ ...row, id: crypto.randomUUID(), done_at: null }));
      task.fm_task_steps.push(...rows);
      return Promise.resolve(Response.json(rows));
    }
    if (pathname.endsWith("/fm_task_steps") && init.method === "DELETE") {
      const ids = /^in\.\((.+)\)$/.exec(searchParams.get("id") ?? "")?.[1]?.split(",");
      if (!ids) throw new Error("step IDs required");
      task.fm_task_steps = task.fm_task_steps.filter((row) =>
        !ids.includes(row.id) || (searchParams.get("done_at") === "is.null" && row.done_at !== null));
      return Promise.resolve(new Response(null, { status: 204 }));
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
  it("新しい歩を追加できなければ元の歩と失敗フラグを保つ", async () => {
    const original = [step(0, now), step(1, null)];
    const { db, task, decompose } = setup(original, false);
    vi.spyOn(db, "insert").mockRejectedValueOnce(new HttpError(502, "database_error"));
    const remove = vi.spyOn(db, "remove");
    expect((await decompose()).status).toBe(502);
    expect(remove).not.toHaveBeenCalled();
    expect(task.fm_task_steps).toEqual(original);
    expect(task.decompose_failed).toBe(false);
  });

  it("元の歩を削除できなければ、追加した歩だけを取り消す", async () => {
    const original = [step(0, now), step(1, null), step(2, null)];
    const { db, task, decompose } = setup(original);
    vi.spyOn(db, "remove").mockRejectedValueOnce(new HttpError(502, "database_error"));
    expect((await decompose()).status).toBe(502);
    expect(task.fm_task_steps).toEqual(original);
    expect(task.decompose_failed).toBe(true);
  });

  it("完了した歩を保ち、新しい歩をその件数から並べて失敗フラグを戻す", async () => {
    const done = step(0, now);
    const { decompose } = setup([done, step(1, null), step(2, null)]);
    const response = await decompose();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      decompose_failed: false, goal: result.goal, load: result.load,
      fm_task_steps: [done, ...result.steps.map((row, index) => ({ ...row, position: index + 1 }))],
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

  it("未完了の歩が0件なら削除せずに追加する", async () => {
    const done = step(0, now);
    const { db, task, decompose } = setup([done]);
    const remove = vi.spyOn(db, "remove");
    expect((await decompose()).status).toBe(200);
    expect(remove).not.toHaveBeenCalled();
    expect(task.fm_task_steps).toMatchObject([done, ...result.steps]);
  });
});
