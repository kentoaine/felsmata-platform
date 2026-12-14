import type { MiddlewareHandler } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { app } from "../src/index";
import { stepRow, taskRow, taskWithSteps, type StepRow, type TaskRow } from "../src/models";
import { splitMinutes } from "../src/pomodoro";
import { fakeScheduler } from "./fake-scheduler";

const userId = "a0e1c50e-3d82-4004-af0a-6507d10dbb39";
const captureId = "9468d61c-fa19-4234-b650-26a639ab1639";
const transcript = "録音の文字起こし";
const capturesURL = "https://example.test/rest/v1/fm_captures";
const saveCaptureURL = "https://example.test/rest/v1/rpc/fm_save_capture";
const tasksURL = "https://example.test/rest/v1/fm_tasks";
const stepsURL = "https://example.test/rest/v1/fm_task_steps";
const openai = "https://api.openai.com/v1/chat/completions";
const dueAt = "2026-12-10T18:30:00+09:00";

vi.mock("../src/auth", () => ({
  requireUser: (async (c, next) => {
    c.set("user", { userId, accessToken: "" });
    c.set("db", new Db("https://example.test", ""));
    await next();
  }) satisfies MiddlewareHandler<AppEnv>,
}));

afterEach(() => vi.unstubAllGlobals());

function request(input: { transcript: string; captureId?: string } = { transcript, captureId }) {
  return app.request("/v1/capture/extract", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  }, fakeScheduler().bindings);
}

function candidate(title = "資料を送る", minutes = 60) {
  return { title, minutes, dueAt };
}

const taskInsert = z.array(z.object({
  id: z.uuid(), title: z.string(), due_at: z.string().nullable(),
}));
const stepInsert = stepRow.omit({ done_at: true }).extend({
  id: z.uuid().optional(), minutes: z.number().int().min(5).max(25),
}).array();

function modelResult(result: object) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
}

function setup(candidates = [candidate()]) {
  const captures = new Set<string>();
  const tasks: TaskRow[] = [];
  const steps: StepRow[] = [];
  const model = vi.fn(() => modelResult({ tasks: candidates }));
  const saveTasks = vi.fn((body: unknown) => {
    const rows = taskInsert.parse(body).map((row) => taskRow.parse({
      ...row, source: "watch", status: "inbox", category_id: null, goal: "", load: "normal", completed_at: null, decompose_failed: false, created_at: "2026-12-07T00:00:00Z",
    }));
    if (rows.some((row) => tasks.some((saved) => saved.id === row.id))) return new Response(null, { status: 409 });
    tasks.push(...rows);
    return Response.json(rows);
  });
  const saveSteps = vi.fn((body: unknown) => {
    const rows = stepInsert.parse(body).map((row) => ({ ...row, id: row.id ?? crypto.randomUUID(), done_at: null }));
    if (rows.some((row) => steps.some((saved) => saved.id === row.id))) return new Response(null, { status: 409 });
    expect(rows.every((row) => tasks.some((task) => task.id === row.task_id))).toBe(true);
    steps.push(...rows);
    return Response.json(rows);
  });
  const saveCapture = vi.fn((body: unknown) => {
    const args = z.object({ p_capture_id: z.uuid(), p_tasks: taskInsert, p_steps: stepInsert }).parse(body);
    const id = args.p_capture_id.toLowerCase();
    if (captures.has(id)) return Response.json(false);
    const previousCount = tasks.length;
    if (args.p_tasks.length) {
      const result = saveTasks(args.p_tasks);
      if (!result.ok) return result;
    }
    if (args.p_steps.length) {
      const result = saveSteps(args.p_steps);
      if (!result.ok) {
        tasks.splice(previousCount);
        return result;
      }
    }
    captures.add(id);
    return Response.json(true);
  });
  const savedTasks = () => tasks.map((t) => ({ ...t, fm_task_phases: [], fm_task_steps: steps.filter((s) => s.task_id === t.id) }));
  const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url, init) => {
    const endpoint = url.split("?")[0];
    if (url === openai && init.method === "POST") return Promise.resolve(model());
    const query = new URL(url).searchParams;
    if (endpoint === capturesURL && init.method === "GET") {
      const id = query.get("capture_id")?.slice(3).toLowerCase() ?? "";
      return Promise.resolve(Response.json(captures.has(id) ? [{ capture_id: id }] : []));
    }
    if (endpoint === tasksURL && init.method === "GET" && query.get("select") === "planned_at") return Promise.resolve(Response.json([]));
    if (endpoint === tasksURL && init.method === "GET") return Promise.resolve(Response.json(savedTasks()));
    if (endpoint === tasksURL && init.method === "DELETE") {
      const id = query.get("id")?.slice(3);
      tasks.splice(0, tasks.length, ...tasks.filter((task) => task.id !== id));
      steps.splice(0, steps.length, ...steps.filter((step) => step.task_id !== id));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    const body: unknown = JSON.parse(typeof init.body === "string" ? init.body : "null");
    if (url === saveCaptureURL && init.method === "POST") return Promise.resolve(saveCapture(body));
    throw new Error(`Unexpected ${String(init.method)} ${url}`);
  });
  vi.stubGlobal("fetch", fetcher);
  return { tasks, steps, captures, model, saveCapture, saveTasks, saveSteps, savedTasks, fetcher };
}

async function createdTasks(response: Response) {
  expect(response.status).toBe(200);
  const result = z.object({ createdTasks: taskWithSteps.extend({ minutes: z.number() }).array() }).parse(await response.json());
  return result.createdTasks;
}

describe("POST /v1/capture/extract", () => {
  it("従来の要求には候補だけを返し、DB に触れない", async () => {
    const { fetcher } = setup();
    const response = await request({ transcript });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tasks: [candidate()] });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([openai]);
  });

  it("抽出0件も処理済みにし、再試行でモデルや登録を呼ばない", async () => {
    const db = setup([]);
    expect(await createdTasks(await request())).toEqual([]);
    expect(db.captures.has(captureId)).toBe(true);
    expect(await createdTasks(await request())).toEqual([]);
    expect(db.model).toHaveBeenCalledTimes(1);
    expect(db.saveCapture).toHaveBeenCalledTimes(1);
    expect(db.saveTasks).not.toHaveBeenCalled();
    expect(db.saveSteps).not.toHaveBeenCalled();
  });

  it("10件のタスクと全ステップを各1回で保存し、各タスクに対応する実在のステップを返す", async () => {
    const minutes = [5, 10, 24, 25, 30, 45, 50, 52, 60, 600];
    const candidates = minutes.map((m, i) => candidate(`作業${String(i)}`, m));
    const db = setup(candidates);
    const result = await createdTasks(await request());
    expect(db.saveTasks).toHaveBeenCalledTimes(1);
    expect(db.saveSteps).toHaveBeenCalledTimes(1);
    expect(result.map((task) => taskWithSteps.parse(task))).toEqual(db.savedTasks());
    expect(result.map((task) => task.minutes)).toEqual(minutes);
    expect(result[0]?.fm_task_steps.map((step) => step.title)).toEqual(["作業0"]);
    expect(result[8]?.fm_task_steps.map((step) => step.title)).toEqual(["作業8（1/3）", "作業8（2/3）", "作業8（3/3）"]);
    expect(new Set(result.map((task) => task.id)).size).toBe(10);
    expect(new Set(db.steps.map((step) => step.id)).size).toBe(db.steps.length);
    expect(result.map((task) => [task.title, task.source, task.status, task.due_at])).toEqual(
      candidates.map(({ title }) => [title, "watch", "inbox", dueAt]),
    );
    expect(result.map((task) => task.fm_task_steps.map((step) => step.minutes))).toEqual(minutes.map(splitMinutes));
    for (const task of result) {
      expect(task.fm_task_steps.map((s) => s.position)).toEqual(task.fm_task_steps.map((_, i) => i));
      expect(task.fm_task_steps.every((step) => step.task_id === task.id && step.done_at === null)).toBe(true);
    }
  });

  it("同じタイトルは前後の空白を取り、最初の見積もりからだけステップを作る", async () => {
    const db = setup([candidate("資料を送る", 60), candidate(" 資料を送る ", 90), candidate("予定を確認", 15)]);
    const result = await createdTasks(await request());
    expect(result.map((t) => [t.title, t.fm_task_steps.map((s) => s.minutes)]))
      .toEqual([["資料を送る", [25, 25, 10]], ["予定を確認", [15]]]);
    expect(db.tasks).toHaveLength(2);
    expect(db.steps).toHaveLength(4);
  });

  it("OpenAI の失敗は空配列として扱わず、書き込まない", async () => {
    const db = setup();
    db.model.mockReturnValueOnce(new Response(null, { status: 503 }));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "model_error" });
    expect(db.saveTasks).not.toHaveBeenCalled();
    expect(db.saveSteps).not.toHaveBeenCalled();
  });

  it("空タイトルを含む抽出は全体を失敗として扱う", async () => {
    const db = setup([candidate(), candidate(" ")]);
    expect((await request()).status).toBe(502);
    expect(db.saveTasks).not.toHaveBeenCalled();
    expect(db.saveSteps).not.toHaveBeenCalled();
  });

  it("タスク登録に失敗したらステップは送信しない", async () => {
    const db = setup();
    db.saveTasks.mockReturnValueOnce(new Response(null, { status: 503 }));
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "database_error" });
    expect(db.saveSteps).not.toHaveBeenCalled();
  });

  it("ステップ登録失敗時は親も処理済み記録も残らず、同じ録音を再試行できる", async () => {
    const db = setup([candidate("資料を送る", 60), candidate("確認する", 10)]);
    db.saveSteps.mockReturnValueOnce(new Response(null, { status: 503 }));
    expect((await request()).status).toBe(502);
    expect(db.tasks).toHaveLength(0);
    expect(db.steps).toHaveLength(0);
    expect(db.captures.size).toBe(0);
    const result = await createdTasks(await request());
    expect(result.map((task) => taskWithSteps.parse(task))).toEqual(db.savedTasks());
    expect(result.map((task) => task.fm_task_steps.map((step) => step.minutes))).toEqual([[25, 25, 10], [10]]);
    expect(db.captures.has(captureId)).toBe(true);
  });

  it("完了後の応答を失っても、再試行は読取だけで全ステップ付きの保存結果を返す", async () => {
    const db = setup([candidate("資料を送る", 52)]);
    const first = await createdTasks(await request());
    expect(first[0]?.minutes).toBe(52);
    db.fetcher.mockClear();
    const replay = await createdTasks(await request({ transcript, captureId: captureId.toUpperCase() }));
    expect(replay).toEqual(first.map((t) => ({ ...t, minutes: 50 })));
    expect(replay[0]?.fm_task_steps.map((step) => step.minutes)).toEqual([25, 25]);
    expect(db.fetcher.mock.calls.map(([url, init]) => [url.split("?")[0], init.method])).toEqual([[capturesURL, "GET"], [tasksURL, "GET"]]);
  });

  it("Inbox の一部、次に全件を削除しても再試行は残っているタスクだけを返す", async () => {
    const db = setup([candidate(), candidate("確認する", 10)]);
    const first = await createdTasks(await request());
    for (const [index, task] of first.entries()) {
      const deletion = await app.request(`/v1/tasks/${task.id}`, { method: "DELETE" }, fakeScheduler().bindings);
      expect(deletion.status).toBe(204);
      expect(await createdTasks(await request())).toEqual(first.slice(index + 1));
    }
    expect(db.model).toHaveBeenCalledTimes(1);
    expect(db.saveCapture).toHaveBeenCalledTimes(1);
    expect(db.saveTasks).toHaveBeenCalledTimes(1);
    expect(db.saveSteps).toHaveBeenCalledTimes(1);
  });

  it("確定前に別の抽出が始まっても、先に確定した0件を維持する", async () => {
    const db = setup([]);
    expect(await createdTasks(await request())).toEqual([]);
    db.fetcher.mockResolvedValueOnce(Response.json([]));
    db.model.mockReturnValueOnce(modelResult({ tasks: [candidate()] }));
    expect(await createdTasks(await request())).toEqual([]);
    expect(db.saveCapture).toHaveBeenCalledTimes(2);
    expect(db.saveTasks).not.toHaveBeenCalled();
    expect(db.saveSteps).not.toHaveBeenCalled();
  });

  it("競合した場合は先に確定したタスクとステップを返す", async () => {
    const db = setup();
    const first = await createdTasks(await request());
    db.fetcher.mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json([]));
    db.model.mockReturnValueOnce(modelResult({ tasks: [candidate("別の候補", 120)] }));
    expect(await createdTasks(await request())).toEqual(first);
    expect(db.saveCapture).toHaveBeenCalledTimes(2);
    expect(db.saveTasks).toHaveBeenCalledTimes(1);
    expect(db.saveSteps).toHaveBeenCalledTimes(1);
  });

  it("旧形式の保存済みタスクを再抽出せず、処理済みとして引き継ぐ", async () => {
    const db = setup();
    const first = await createdTasks(await request());
    db.captures.clear();
    expect(await createdTasks(await request())).toEqual(first);
    expect(db.model).toHaveBeenCalledTimes(1);
    expect(db.captures.has(captureId)).toBe(true);
    expect(db.saveTasks).toHaveBeenCalledTimes(1);
    expect(db.saveSteps).toHaveBeenCalledTimes(1);
  });

  it("旧形式で親だけ残ったタスクは、ステップを補ってから処理済みにする", async () => {
    const db = setup();
    await createdTasks(await request());
    db.captures.clear();
    db.steps.splice(0);
    db.model.mockReturnValueOnce(modelResult({ minutes: [80] }));
    const result = await createdTasks(await request());
    expect(result.map((task) => task.fm_task_steps.map((step) => step.minutes))).toEqual([[25, 25, 25, 5]]);
    expect(db.captures.has(captureId)).toBe(true);
    expect(db.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("Inbox から採用する PATCH は抽出時に保存した内訳を維持する", async () => {
    const db = setup();
    const [task] = await createdTasks(await request());
    if (!task) throw new Error("missing task");
    const adopted = { ...taskWithSteps.parse(task), status: "open" };
    db.fetcher.mockClear().mockResolvedValueOnce(Response.json([adopted])).mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(Response.json([adopted]));
    const response = await app.request(`/v1/tasks/${task.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "open" }),
    }, fakeScheduler().bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(adopted);
    expect(db.fetcher.mock.calls.map(([url, init]) => `${String(init.method)} ${new URL(url).searchParams.get("select") ?? ""}`))
      .toEqual(["PATCH *", "GET planned_at", "GET group_task_id", expect.stringMatching(/^GET \*/)]);
  });
});

it("既存の POST /v1/tasks は見積もりを分割し、従来の単一タスク形式で返す", async () => {
  const { fetcher } = setup();
  const task = {
    id: captureId, title: "資料を送る", due_at: null, category_id: null, status: "open", source: "manual",
    goal: "", load: "normal", completed_at: null, decompose_failed: false, created_at: "2026-12-07T00:00:00Z",
  };
  const inputSteps = [25, 25, 10].map((minutes, position) => ({
    task_id: task.id, title: `資料を送る（${String(position + 1)}/3）`, minutes, position,
  }));
  const steps = inputSteps.map((step) => ({ ...step, id: crypto.randomUUID(), done_at: null }));
  fetcher.mockResolvedValueOnce(Response.json([task])).mockResolvedValueOnce(Response.json(steps));
  const response = await app.request("/v1/tasks", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: task.title, minutes: 60 }),
  }, {});
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ ...task, fm_task_phases: [], fm_task_steps: steps });
  expect(fetcher.mock.calls[1]).toMatchObject([`${stepsURL}?select=*`, { method: "POST", body: JSON.stringify(inputSteps) }]);
});
