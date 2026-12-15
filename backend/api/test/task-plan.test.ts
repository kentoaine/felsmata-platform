import { TASK_KINDS, estimateTask, taskKindSpec } from "@felsmata/rhythm";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import { HttpError } from "../src/http";
import type { StepRow, TaskWithSteps } from "../src/models";
import type { Env } from "../src/env";
import { decomposeIntoPlan, listTasks, tasks } from "../src/routes/tasks";
import { fakeReplaceTaskPlan } from "./fake-replace-task-plan";

const now = "2026-12-09T08:00:00Z";
const weightRows = [{
  kind: "slides", phase_key: "*", multiplier: 1.5, skip: false, source: "call", updated_at: now,
}];

interface Options {
  rows?: TaskWithSteps[];
  weights?: object[];
  failPlan?: boolean;
  /** 計画の保存が通信断(HttpError でない失敗)で落ちる。 */
  planNetworkError?: boolean;
  /** 計画を保存したあとの読み直しが落ちる。 */
  failReadAfterPlan?: boolean;
  /** 計画を保存する直前に呼ぶ。完了の変化を再現する。 */
  beforePlan?: (task: TaskWithSteps) => void;
  answers?: Record<string, object | undefined>;
}

function taskRow(overrides: Partial<TaskWithSteps> = {}): TaskWithSteps {
  return {
    id: crypto.randomUUID(), title: "ゼミ発表スライド", goal: "", load: "normal", status: "open", source: "manual",
    category_id: null, due_at: null, created_at: now, completed_at: null, decompose_failed: false,
    kind: null, quantity: null, estimate_minutes: null, estimate_source: null, estimate_scale: null,
    fm_task_steps: [], fm_task_phases: [], ...overrides,
  };
}

function setup(options: Options = {}) {
  const rows = options.rows ?? [];
  const rpcBodies: unknown[] = [];
  let planned = false;
  const db = new Db("https://db.example", "", "", (url, init) => {
    const { pathname, search } = new URL(url);
    const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
    const target = pathname.split("/").pop();
    if (target === "fm_memories" || target === "fm_categories") return Promise.resolve(Response.json([]));
    if (target === "fm_task_kind_weights") return Promise.resolve(Response.json(options.weights ?? []));
    if (target === "fm_replace_task_plan") {
      rpcBodies.push(body);
      if (options.failPlan) return Promise.resolve(new Response("{}", { status: 500 }));
      if (options.planNetworkError) return Promise.reject(new TypeError("fetch failed"));
      planned = true;
      const args = body as { p_task_id: string };
      const task = rows.find((row) => row.id === args.p_task_id);
      if (task) options.beforePlan?.(task);
      return Promise.resolve(Response.json(fakeReplaceTaskPlan(task, body)));
    }
    if (target === "fm_tasks" && init.method === "GET") {
      if (options.failReadAfterPlan && planned) return Promise.resolve(new Response("{}", { status: 503 }));
      const id = /id=eq\.([0-9a-f-]+)/.exec(search)?.[1];
      return Promise.resolve(Response.json(rows.filter((row) => id === undefined || row.id === id)));
    }
    if (target === "fm_tasks" && init.method === "POST") {
      const created = taskRow(body as Partial<TaskWithSteps>);
      rows.push(created);
      return Promise.resolve(Response.json([created]));
    }
    if (target === "fm_tasks" && init.method === "PATCH") {
      const task = rows.find((row) => search.includes(row.id));
      Object.assign(task ?? {}, body);
      return Promise.resolve(Response.json(task ? [task] : []));
    }
    if (target === "fm_tasks" && init.method === "DELETE") {
      rows.splice(0, rows.length, ...rows.filter((row) => !search.includes(row.id)));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (target === "fm_task_steps" && init.method === "POST") {
      const steps = (body as Partial<StepRow>[]).map((step, position) => ({
        ...step, id: crypto.randomUUID(), position, done_at: null, phase_id: null,
      } as StepRow));
      const task = rows.find((row) => row.id === steps[0]?.task_id);
      task?.fm_task_steps.push(...steps);
      return Promise.resolve(Response.json(steps));
    }
    if (target === "fm_task_kind_weights" || init.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    throw new Error(`unexpected database request: ${init.method ?? ""} ${pathname}`);
  });
  const model = vi.fn((_url: string, init: RequestInit) => {
    const request = JSON.parse(typeof init.body === "string" ? init.body : "{}") as { response_format: { json_schema: { name: string } } };
    const answer = options.answers?.[request.response_format.json_schema.name];
    return Promise.resolve(answer
      ? Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })
      : new Response("{}", { status: 500 }));
  });
  vi.stubGlobal("fetch", model);
  const api = new Hono<AppEnv>().use(async (c, next) => {
    c.set("db", db);
    await next();
  }).route("/", tasks).onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
    throw error;
  });
  const send = (path: string, method: string, json?: unknown) => api.request(path, {
    method, ...(json === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) }),
  }, {});
  return { rows, db, model, rpcBodies, send, post: (path: string, json?: unknown) => send(path, "POST", json) };
}

afterEach(() => vi.unstubAllGlobals());

const classification = { kind: "report", quantity: 8, scale: 1.2, goal: "8ページのレポートを提出する" };
const titles = (count: number) => ({
  goal: "20枚のスライドを作る",
  phases: [{ key: "outline", stepTitles: Array.from({ length: count }, (_, i) => `構成を${String(i + 1)}つ決める`) }],
});
const withStep = (row: TaskWithSteps, title = "元の歩") => {
  row.fm_task_steps = [{ id: crypto.randomUUID(), task_id: row.id, title, minutes: 25, position: 0, done_at: null, phase_id: null }];
  return row;
};
const slidesTask = (extra: Partial<TaskWithSteps> = {}) => taskRow({ kind: "slides", quantity: 20, estimate_source: "table", ...extra });

it("タスクの取得では一歩と工程を残し、外部 AI が返した旧データを出さない", async () => {
  const task = withStep(taskRow());
  const db = new Db("https://db.example", "", "", (url) => {
    const query = new URL(url).searchParams;
    expect(query.get("select")).toBe("*,fm_task_steps(*),fm_task_phases(*)");
    expect(query.get("fm_task_phases.order")).toBe("position.asc");
    return Promise.resolve(Response.json([{ ...task, fm_prep_requests: [{ result: "旧資料" }] }]));
  });
  expect(await listTasks(db)).toEqual([task]);
});

describe("POST /tasks", () => {
  it("類型も量も無ければ今のまま、分数を25分ずつに割り、LLM を呼ばない", async () => {
    const { post, model } = setup();
    const response = await post("/tasks", { title: "資料を読む", minutes: 60 });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      kind: null, fm_task_phases: [], fm_task_steps: [{ minutes: 25 }, { minutes: 25 }, { minutes: 10 }],
    });
    expect(model).not.toHaveBeenCalled();
  });

  it("類型を指定すると、LLM を呼ばずに表と本人の重みから工程と歩を作って201を返す", async () => {
    const { post, model, rows } = setup({ weights: weightRows });
    const response = await post("/tasks", { title: "ゼミ発表スライド", kind: "slides", quantity: 20, minutes: 5 });
    const expected = estimateTask(taskKindSpec("slides"), 20, [{ phaseKey: "*", multiplier: 1.5, skip: false }]);
    expect(response.status).toBe(201);
    const body = await response.json<TaskWithSteps>();
    expect(body).toMatchObject({
      kind: "slides", quantity: 20, estimate_minutes: expected.totalMinutes, estimate_source: "table",
      estimate_scale: null, decompose_failed: false,
    });
    expect(body.fm_task_phases.map((phase) => [phase.phase_key, phase.minutes])).toEqual(expected.phases.map((phase) => [phase.key, phase.minutes]));
    expect(body.fm_task_steps.reduce((sum, step) => sum + step.minutes, 0)).toBe(expected.totalMinutes);
    expect(body.fm_task_steps.every((step) => step.phase_id !== null && step.minutes <= 25)).toBe(true);
    expect(model).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it("量を省くと既定の量を使う", async () => {
    const { post } = setup();
    const response = await post("/tasks", { title: "レポート", kind: "report" });
    const spec = taskKindSpec("report");
    expect(await response.json()).toMatchObject({ quantity: spec.defaultQuantity });
  });

  it("実績の補正前には通話の重みを残し、工程ごとに丸めた分数を計画と一緒に保存する", async () => {
    const actuals = { kind: "slides", phase_key: "@actuals", multiplier: 1.37, skip: false, source: "actuals", updated_at: now };
    const { post, rpcBodies } = setup({ weights: [...weightRows, actuals] });
    const response = await post("/tasks", { title: "資料", kind: "slides", quantity: 11 });
    const spec = taskKindSpec("slides");
    const call = { phaseKey: "*", multiplier: 1.5, skip: false };
    const base = estimateTask(spec, 11, [call]).totalMinutes;
    const total = estimateTask(spec, 11, [call, { phaseKey: "@actuals", multiplier: 1.37, skip: false }]).totalMinutes;
    expect(rpcBodies[0]).toMatchObject({ p_plan: { estimate_before_actuals: base, estimate_minutes: total } });
    expect(await response.json()).toMatchObject({ estimate_minutes: total });
  });

  it("auto は分類を待たず、失敗フラグを立てた今の形で即201を返す", async () => {
    const { post, model } = setup();
    const response = await post("/tasks", { title: "何か", kind: "auto", minutes: 30 });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      decompose_failed: true, kind: null, estimate_minutes: null, fm_task_phases: [], fm_task_steps: [{ minutes: 25 }, { minutes: 5 }],
    });
    expect(model).not.toHaveBeenCalled();
  });

  it("量だけの指定は kind_required、上限超過は quantity_out_of_range で、どちらもタスクを作らない", async () => {
    const { post, rows } = setup();
    const quantityOnly = await post("/tasks", { title: "資料", quantity: 5 });
    expect(quantityOnly.status).toBe(422);
    expect(await quantityOnly.json()).toEqual({ error: "kind_required" });
    const tooMany = await post("/tasks", { title: "資料", kind: "slides", quantity: taskKindSpec("slides").maxQuantity + 1 });
    expect(tooMany.status).toBe(422);
    expect(await tooMany.json()).toEqual({ error: "quantity_out_of_range" });
    expect((await post("/tasks", { title: "資料", kind: "slides", quantity: 0 })).status).toBe(400);
    expect(rows).toHaveLength(0);
  });

  it("計画の保存に失敗しても、25分の一歩と失敗フラグを付けて201を返す", async () => {
    const { post, rows } = setup({ failPlan: true });
    const response = await post("/tasks", { title: "ゼミ発表スライド", kind: "slides", quantity: 20 });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ decompose_failed: true, fm_task_phases: [], fm_task_steps: [{ minutes: 25 }] });
    expect(rows[0]?.fm_task_steps).toHaveLength(1);
  });

  it("計画の保存に失敗しても、本人が選んだ類型と量は行に残る", async () => {
    const { post, rows } = setup({ failPlan: true });
    await post("/tasks", { title: "レポート", kind: "report", quantity: 3000 });
    expect(rows[0]).toMatchObject({ kind: "report", quantity: 3000, decompose_failed: true });
  });

  it("通信断のような HttpError でない失敗でも、歩の無いタスクを残さず、25分の一歩と失敗フラグを付けてから投げ直す", async () => {
    const { post, rows } = setup({ planNetworkError: true });
    await expect(post("/tasks", { title: "ゼミ発表スライド", kind: "slides", quantity: 20 })).rejects.toThrow(TypeError);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decompose_failed: true });
    expect(rows[0]?.fm_task_steps.map((step) => step.minutes)).toEqual([25]);
  });

  it("計画を保存できたあとの読み直しが落ちても、保存した計画に25分の一歩と失敗フラグを重ねない", async () => {
    const { post, rows } = setup({ failReadAfterPlan: true });
    const response = await post("/tasks", { title: "ゼミ発表スライド", kind: "slides", quantity: 20 });
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(rows[0]?.decompose_failed).toBe(false);
    expect(rows[0]?.fm_task_steps.every((step) => step.phase_id !== null)).toBe(true);
  });

  it("auto に量を付けるときは、どの類型の上限も超える量を422で断る", async () => {
    const { post, rows } = setup();
    expect((await post("/tasks", { title: "資料", kind: "auto", quantity: 20001 })).status).toBe(422);
    expect((await post("/tasks", { title: "資料", kind: "auto", quantity: 2000 })).status).toBe(201);
    expect(rows).toHaveLength(1);
  });

  it.each(TASK_KINDS)("類型 %s を既定の量で保存できる", async (kind) => {
    const { post } = setup();
    const response = await post("/tasks", { title: "課題", kind });
    expect(response.status).toBe(201);
    const body = await response.json<TaskWithSteps>();
    expect(body.fm_task_steps.length).toBeGreaterThan(0);
    expect(body.estimate_minutes).toBe(body.fm_task_phases.reduce((sum, phase) => sum + phase.minutes, 0));
  });
});

describe("POST /tasks/:id/decompose", () => {
  it.each([undefined, {}])("本文 %j でも通り、行の類型と量で骨組みを作って題名をつける", async (body) => {
    const row = slidesTask();
    const { post, model, rpcBodies } = setup({ rows: [row], answers: { task_step_titles: titles(2) } });
    const response = await post(`/tasks/${row.id}/decompose`, body);
    expect(response.status).toBe(200);
    const saved = await response.json<TaskWithSteps>();
    const expected = estimateTask(taskKindSpec("slides"), 20, []);
    expect(saved).toMatchObject({ kind: "slides", quantity: 20, estimate_minutes: expected.totalMinutes, estimate_source: "table", goal: "20枚のスライドを作る" });
    expect(saved.fm_task_steps.slice(0, 2).map((step) => step.title)).toEqual(["構成を1つ決める", "構成を2つ決める"]);
    expect(model).toHaveBeenCalledTimes(1);
    expect(rpcBodies).toHaveLength(2);
  });

  it("題名の LLM が落ちても骨組みは残り、200を返す", async () => {
    const row = slidesTask();
    const { post } = setup({ rows: [row] });
    const response = await post(`/tasks/${row.id}/decompose`, {});
    expect(response.status).toBe(200);
    const saved = await response.json<TaskWithSteps>();
    expect(saved.fm_task_phases.length).toBeGreaterThan(1);
    expect(saved.fm_task_steps[0]?.title).toMatch(/^.+\(1\/\d+\)$/);
  });

  it("類型が無ければ分類し、範囲外の量は既定の量に任せ、倍率は切って llm として保存する", async () => {
    const row = taskRow({ title: "経済学のレポート" });
    const { post, model } = setup({ rows: [row], answers: { task_classify: { ...classification, quantity: 99999, scale: 9 } } });
    const response = await post(`/tasks/${row.id}/decompose`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      kind: "report", quantity: taskKindSpec("report").defaultQuantity, estimate_scale: 3, estimate_source: "llm", goal: classification.goal,
    });
    expect(model).toHaveBeenCalledTimes(2);
  });

  it("auto で作った行の量が分類された類型の範囲外なら、その量を捨てて LLM の量を使い、422にしない", async () => {
    const row = taskRow({ title: "ゼミの資料", quantity: 2000, decompose_failed: true });
    const { post } = setup({ rows: [row], answers: { task_classify: { ...classification, kind: "slides", quantity: 12, scale: 1 } } });
    const response = await post(`/tasks/${row.id}/decompose`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "slides", quantity: 12, decompose_failed: false });
  });

  it("auto で作った行の量が、分類された類型の範囲に収まるなら使う", async () => {
    const row = taskRow({ title: "経済学のレポート", quantity: 2000, decompose_failed: true });
    const { post } = setup({ rows: [row], answers: { task_classify: { ...classification, quantity: null, scale: 1 } } });
    expect(await (await post(`/tasks/${row.id}/decompose`)).json()).toMatchObject({ kind: "report", quantity: 2000 });
  });

  it("口にした時間が重みなしの基準と同じなら倍率にせず、承認済みの省略がそのまま効く", async () => {
    const row = taskRow({ title: "レポート", kind: "report", quantity: 2000, estimate_source: "table" });
    const skip = [{ kind: "report", phase_key: "research", multiplier: 1, skip: true, source: "call", updated_at: now }];
    const { db, rows } = setup({ rows: [row], weights: skip });
    const table = estimateTask(taskKindSpec("report"), 2000, []).totalMinutes;
    await decomposeIntoPlan(db, {} as Env, row, {}, { statedMinutes: table });
    const weighted = estimateTask(taskKindSpec("report"), 2000, [{ phaseKey: "research", multiplier: 1, skip: true }]).totalMinutes;
    expect(weighted).toBeLessThan(table);
    expect(rows[0]).toMatchObject({ estimate_source: "table", estimate_scale: null, estimate_minutes: weighted });
  });

  it("口にした時間が重みなしの基準と大きく違えば、その比を倍率にする", async () => {
    const row = taskRow({ title: "レポート", kind: "report", quantity: 2000, estimate_source: "table" });
    const { db, rows } = setup({ rows: [row] });
    await decomposeIntoPlan(db, {} as Env, row, {}, { statedMinutes: 570 });
    expect(rows[0]).toMatchObject({ estimate_source: "stated", estimate_scale: 2 });
  });

  it("類型を変えて分け直すと、新しい見積もりに無い工程の完了分は先頭から引き、歩の合計が見積もりを超えない", async () => {
    const phaseId = crypto.randomUUID();
    const row = slidesTask();
    Object.assign(row, {
      fm_task_phases: [{ id: phaseId, task_id: row.id, phase_key: "build", title: "スライドを作る", todo: "", minutes: 100, base_minutes: 100, load: "normal", position: 2, skipped: false }],
    });
    row.fm_task_steps = [{ id: crypto.randomUUID(), task_id: row.id, title: "作る", minutes: 25, position: 0, done_at: now, phase_id: phaseId }];
    const { post } = setup({ rows: [row] });
    const response = await post(`/tasks/${row.id}/decompose`, { kind: "report", quantity: 2000 });
    expect(response.status).toBe(200);
    const saved = await response.json<TaskWithSteps>();
    expect(saved.fm_task_steps.reduce((sum, step) => sum + step.minutes, 0)).toBe(saved.estimate_minutes);
  });

  it("分類に失敗したら502 model_error を返し、タスクを変えない", async () => {
    const row = withStep(taskRow());
    const before = structuredClone(row);
    const { post, rpcBodies } = setup({ rows: [row] });
    const response = await post(`/tasks/${row.id}/decompose`);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "model_error" });
    expect(row).toEqual(before);
    expect(rpcBodies).toHaveLength(0);
  });

  it("本文の類型と量は行の値より優先し、auto なら分類し直す", async () => {
    const row = slidesTask();
    const { post } = setup({ rows: [row] });
    const response = await post(`/tasks/${row.id}/decompose`, { kind: "report", quantity: 6 });
    expect(await response.json()).toMatchObject({ kind: "report", quantity: 6, estimate_scale: null });
    const reclassified = setup({ rows: [slidesTask()], answers: { task_classify: classification } });
    const again = await reclassified.post(`/tasks/${reclassified.rows[0]?.id ?? ""}/decompose`, { kind: "auto" });
    expect(await again.json()).toMatchObject({ kind: "report", estimate_source: "llm" });
  });

  it("本文の量が上限を超えたら422を返し、何も変えない", async () => {
    const row = slidesTask();
    const { post, rpcBodies } = setup({ rows: [row] });
    const response = await post(`/tasks/${row.id}/decompose`, { quantity: 101 });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "quantity_out_of_range" });
    expect(rpcBodies).toHaveLength(0);
  });

  it("完了した歩は残し、残りの分数だけを歩にして、完了の合計は見積もりを超えない", async () => {
    const row = slidesTask();
    const estimate = estimateTask(taskKindSpec("slides"), 20, []);
    const first = estimate.phases[0];
    const done = { id: crypto.randomUUID(), task_id: row.id, title: "済み", minutes: 25, position: 3, done_at: now, phase_id: null };
    row.fm_task_steps = [done, { ...done, id: crypto.randomUUID(), title: "未完了", position: 4, done_at: null }];
    const { post } = setup({ rows: [row] });
    const saved = await (await post(`/tasks/${row.id}/decompose`, {})).json<TaskWithSteps>();
    expect(saved.fm_task_steps[0]).toMatchObject({ title: "済み", position: 3 });
    expect(saved.fm_task_steps.reduce((sum, step) => sum + step.minutes, 0)).toBe(estimate.totalMinutes);
    expect(first?.minutes).toBeGreaterThan(25);
    expect(saved.fm_task_steps.filter((step) => step.done_at === null).every((step) => step.position > 3)).toBe(true);
  });

  it("保存の直前に完了が変わっても、読み直して1回だけ再試行する", async () => {
    const row = withStep(slidesTask(), "歩");
    let changed = false;
    const { post, rpcBodies } = setup({
      rows: [row],
      beforePlan: (task) => {
        const step = task.fm_task_steps[0];
        if (!changed && step) { step.done_at = now; changed = true; }
      },
    });
    expect((await post(`/tasks/${row.id}/decompose`, {})).status).toBe(200);
    expect(rpcBodies).toHaveLength(2);
    expect(row.fm_task_steps[0]?.done_at).toBe(now);
  });

  it("何度読み直しても完了が合わなければ409 task_changed を返す", async () => {
    const row = withStep(slidesTask(), "歩");
    let extra = 0;
    const { post, rpcBodies } = setup({
      rows: [row],
      beforePlan: (task) => {
        extra += 5;
        task.fm_task_steps.push({ id: crypto.randomUUID(), task_id: task.id, title: "終わり", minutes: extra, position: extra, done_at: now, phase_id: null });
      },
    });
    const response = await post(`/tasks/${row.id}/decompose`, {});
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "task_changed" });
    expect(rpcBodies).toHaveLength(2);
  });

  it("全部終わっていれば何も変えずに200を返す", async () => {
    const estimate = estimateTask(taskKindSpec("slides"), 20, []);
    const row = slidesTask();
    row.fm_task_steps = [{ id: crypto.randomUUID(), task_id: row.id, title: "全部", minutes: estimate.totalMinutes, position: 0, done_at: now, phase_id: null }];
    const { post, rpcBodies, model } = setup({ rows: [row] });
    expect((await post(`/tasks/${row.id}/decompose`, {})).status).toBe(200);
    expect(rpcBodies).toHaveLength(0);
    expect(model).not.toHaveBeenCalled();
  });

  it("タスクが無ければ404、計画の保存の失敗は元の歩を保って502を返す", async () => {
    const missing = setup();
    expect((await missing.post(`/tasks/${crypto.randomUUID()}/decompose`, {})).status).toBe(404);
    const row = withStep(slidesTask());
    const before = structuredClone(row);
    const failing = setup({ rows: [row], failPlan: true });
    expect((await failing.post(`/tasks/${row.id}/decompose`, {})).status).toBe(502);
    expect(row).toEqual(before);
  });
});

describe("POST /tasks/estimate", () => {
  it("本人の重みを掛けた値を返し、保存した値と一致する", async () => {
    const { post } = setup({ weights: weightRows });
    const shown = await (await post("/tasks/estimate", { kind: "slides", quantity: 20 })).json<{ totalMinutes: number; phases: object[] }>();
    const saved = await (await post("/tasks", { title: "発表", kind: "slides", quantity: 20 })).json<TaskWithSteps>();
    expect(shown.totalMinutes).toBe(saved.estimate_minutes);
    expect(shown).toMatchObject({ kind: "slides", quantity: 20, capped: false });
    expect(shown.phases[0]).toEqual({ key: expect.any(String) as string, name: expect.any(String) as string, minutes: expect.any(Number) as number, skipped: false });
  });

  it("量が無ければ既定の量、auto と上限超過は断り、何も保存しない", async () => {
    const { post, rows } = setup();
    const response = await post("/tasks/estimate", { kind: "report" });
    expect(await response.json()).toMatchObject({ quantity: taskKindSpec("report").defaultQuantity });
    expect((await post("/tasks/estimate", { kind: "auto" })).status).toBe(400);
    expect((await post("/tasks/estimate", { kind: "slides", quantity: 101 })).status).toBe(422);
    expect(rows).toHaveLength(0);
  });
});

describe("GET /task-kinds と /task-weights", () => {
  it("10類型の工程と出典を返す", async () => {
    const { send } = setup();
    const { kinds } = await (await send("/task-kinds", "GET")).json<{ kinds: { kind: string; phases: object[]; sources: object[] }[] }>();
    expect(kinds.map((kind) => kind.kind)).toEqual([...TASK_KINDS]);
    expect(kinds[0]?.phases[0]).toEqual({ key: expect.any(String) as string, name: expect.any(String) as string, todo: expect.any(String) as string, skippable: expect.any(Boolean) as boolean });
  });

  it("重みを camelCase で返し、基準に戻す操作は行が無くても204", async () => {
    const { send, db } = setup({ weights: weightRows });
    expect(await (await send("/task-weights", "GET")).json()).toEqual({
      weights: [{ kind: "slides", phaseKey: "*", multiplier: 1.5, skip: false, source: "call", updatedAt: now }],
    });
    const remove = vi.spyOn(db, "remove").mockResolvedValue();
    expect((await send("/task-weights/slides/*", "DELETE")).status).toBe(204);
    expect(remove).toHaveBeenCalledWith("fm_task_kind_weights", "kind=eq.slides&phase_key=eq.*");
    expect((await send("/task-weights/slides/%40actuals", "DELETE")).status).toBe(204);
    expect(remove).toHaveBeenLastCalledWith("fm_task_kind_weights", "kind=eq.slides&phase_key=eq.%40actuals");
    expect((await send("/task-weights/slides/Bad", "DELETE")).status).toBe(400);
  });
});
