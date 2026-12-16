import { TASK_KINDS, TASK_KIND_TABLE, personalizedEstimate, planDateFor, taskKindSpec, type TaskKind } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { syncAgreedStarts } from "../agreed-starts";
import { clampMultiplier } from "../call-weight";
import { markLinkedTeamTasksDoing } from "../team-progress";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import { categoryRow, stepRow, taskRow, taskWithSteps, type TaskWithSteps } from "../models";
import { splitMinutes } from "../pomodoro";
import {
  classifyTask, estimateFor, inRangeQuantity, isTaskKind, loadWeights, remainingSteps, requireQuantityInRange, savePlan, statedScale,
  suggestStepTitles, weightRow, type PlanSettings, type SaveOutcome, type TaskContext,
} from "../task-plan";
import { logUpstreamStatus } from "../upstream-log";
import { recentLongMemories } from "./memories";
import { taskKinds } from "./task-kinds";

const id = z.object({ id: z.uuid() });
const timestamp = z.iso.datetime({ offset: true });

const actualsQuery = z.object({
  limit: z.string().regex(/^\d+$/).pipe(z.coerce.number<string>().int().min(1).max(200)).default(50),
});
const taskActualRow = z.object({
  task_id: z.uuid(),
  estimated_minutes: z.number().int(),
  actual_minutes: z.number().int(),
  sessions: z.number().int(),
  completed_at: taskRow.shape.completed_at,
});

// 100分を基準にして、整数分で返る中央値を DB の小数第2位までの倍率にする。
const MINUTES_PER_UNIT_MULTIPLIER = 100;
async function updateActualsWeight(db: Db, task: TaskWithSteps): Promise<void> {
  if (task.status !== "done" || !task.completed_at || !isTaskKind(task.kind) || task.decompose_failed) return;
  let resource: "fm_task_actuals" | "fm_task_kind_weights" = "fm_task_actuals";
  try {
    const rows = await db.rpc("fm_task_actuals", { p_limit: 200, p_kind: task.kind }, taskActualRow.array());
    if (!rows.some((row) => row.task_id === task.id)) return;
    const minutes = personalizedEstimate(MINUTES_PER_UNIT_MULTIPLIER, rows.map((row) => ({
      estimatedMinutes: row.estimated_minutes, actualMinutes: row.actual_minutes,
    })));
    if (minutes === undefined) return;
    resource = "fm_task_kind_weights";
    await db.upsert("fm_task_kind_weights", "user_id,kind,phase_key", {
      kind: task.kind, phase_key: "@actuals", source: "actuals", skip: false,
      multiplier: clampMultiplier(minutes / MINUTES_PER_UNIT_MULTIPLIER), updated_at: new Date().toISOString(),
    }, weightRow);
  } catch (error) {
    if (!(error instanceof HttpError)) logUpstreamStatus("PostgREST", resource, 0);
  }
}

const newTask = z.object({
  title: z.string().trim().min(1).max(120),
  categoryId: z.uuid().nullable().default(null),
  dueAt: timestamp.nullable().default(null),
  plannedAt: timestamp.nullable().optional(),
  minutes: z.number().int().min(5).max(600).default(25),
  status: z.enum(["inbox", "open"]).default("open"),
  source: z.enum(["manual", "call", "watch", "import"]).default("manual"),
  goal: z.string().trim().max(200).default(""),
  externalId: z.string().min(1).max(200).nullable().default(null),
  kind: z.enum([...TASK_KINDS, "auto"]).optional(),
  quantity: z.number().int().min(1).optional(),
});
export type NewTask = z.infer<typeof newTask>;

const taskPatch = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  categoryId: z.uuid().nullable().optional(),
  dueAt: timestamp.nullable().optional(),
  goal: z.string().max(200).optional(),
  load: z.enum(["light", "normal", "heavy"]).optional(),
  status: z.enum(["inbox", "open", "done"]).optional(),
  /** その作業を始めると決めた時刻。通知と、取りかかっていなければ5分後の電話に使う。 */
  plannedAt: timestamp.nullable().optional(),
});

const decomposeRequest = z.object({
  kind: z.enum([...TASK_KINDS, "auto"]).optional(),
  quantity: z.number().int().min(1).optional(),
});
type DecomposeRequest = z.infer<typeof decomposeRequest>;

export async function listTasks(db: Db, filter = "status=neq.done"): Promise<TaskWithSteps[]> {
  return db.select("fm_tasks",
    `select=*,fm_task_steps(*),fm_task_phases(*)&fm_task_phases.order=position.asc&${filter}&order=due_at.asc.nullslast,created_at.asc`,
    taskWithSteps);
}

export function initialTaskSteps(taskId: string, title: string, totalMinutes: number) {
  const parts = splitMinutes(totalMinutes);
  return parts.map((minutes, position) => ({
    task_id: taskId,
    title: parts.length === 1 ? title : `${title}（${String(position + 1)}/${String(parts.length)}）`.slice(0, 120),
    minutes,
    position,
  }));
}

async function insertTask(db: Db, input: NewTask, extra: object = {}) {
  const [task] = await db.insert("fm_tasks", {
    title: input.title,
    category_id: input.categoryId,
    due_at: input.dueAt,
    planned_at: input.plannedAt,
    status: input.status,
    source: input.source,
    goal: input.goal,
    external_id: input.externalId,
    ...extra,
  }, taskRow);
  if (!task) throw new HttpError(502, "database_error");
  return task;
}

/** 類型を決めないタスク。`kind: "auto"` は分類を /decompose に任せるので、失敗フラグを立てて返す。 */
export async function createTask(db: Db, input: NewTask): Promise<TaskWithSteps> {
  if (input.kind === "auto" && input.quantity !== undefined && input.quantity > Math.max(...TASK_KIND_TABLE.map((spec) => spec.maxQuantity)))
    throw new HttpError(422, "quantity_out_of_range");
  const task = await insertTask(db, input, input.kind === "auto" ? { decompose_failed: true, quantity: input.quantity ?? null } : {});
  const steps = await db.insert("fm_task_steps", initialTaskSteps(task.id, input.title, input.minutes), stepRow);
  return { ...task, fm_task_steps: steps, fm_task_phases: [] };
}

/** 類型を指定したタスク。表と本人の重みから骨組みを作る。保存に失敗しても、25分の一歩とフラグを残す。 */
async function createKindTask(db: Db, input: NewTask, kind: TaskKind): Promise<TaskWithSteps> {
  const spec = taskKindSpec(kind);
  const quantity = input.quantity ?? null;
  requireQuantityInRange(spec, quantity);
  const task = await insertTask(db, input, { kind, quantity });
  let saved: SaveOutcome | undefined;
  try {
    const settings: PlanSettings = { kind, quantity, scale: null, source: "table", goal: input.goal };
    const estimate = estimateFor(spec, settings, await loadWeights(db, kind));
    saved = await savePlan(db, { ...task, fm_task_steps: [], fm_task_phases: [] }, estimate, settings);
  } catch (error) {
    const failed = await keepAsFailed(db, task, input.title);
    if (!(error instanceof HttpError)) throw error;
    return failed;
  }
  return saved === "saved" ? oneTask(db, task.id) : keepAsFailed(db, task, input.title);
}

/** 骨組みを保存できなかったタスクに、25分の一歩と失敗の印を付ける。それも書けなければタスクごと消す。 */
async function keepAsFailed(db: Db, task: z.infer<typeof taskRow>, title: string): Promise<TaskWithSteps> {
  try {
    const steps = await db.insert("fm_task_steps", initialTaskSteps(task.id, title, 25), stepRow);
    const [failed] = await db.update("fm_tasks", `id=eq.${task.id}`, { decompose_failed: true }, taskRow);
    return { ...(failed ?? task), fm_task_steps: steps, fm_task_phases: [] };
  } catch (error) {
    await db.remove("fm_tasks", `id=eq.${task.id}`).catch(() => undefined);
    throw error;
  }
}

async function taskContext(db: Db, task: TaskWithSteps): Promise<TaskContext> {
  const [long, category] = await Promise.all([
    recentLongMemories(db, "all"),
    task.category_id ? db.select("fm_categories", `select=*&id=eq.${task.category_id}`, categoryRow) : Promise.resolve([]),
  ]);
  return { memories: long.map((memory) => memory.body), category: category[0]?.name ?? null };
}

/** 分類が落ちたら、回数の上限まで同じ問い合わせをやり直す。 */
async function classifyWithRetry(env: Env, task: TaskWithSteps, context: TaskContext, attempts: number) {
  let failure: HttpError | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await classifyTask(env, task, context);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      failure = error;
    }
  }
  throw failure ?? new HttpError(502, "model_error");
}

/** 本文の類型 > 行の類型 > LLM の分類、の順で類型・量・倍率を決める。 */
async function chooseSettings(
  env: Env, task: TaskWithSteps, request: DecomposeRequest, context: TaskContext, classifyAttempts: number,
): Promise<PlanSettings> {
  const fixed = request.kind === "auto" ? undefined : request.kind ?? (isTaskKind(task.kind) ? task.kind : undefined);
  if (fixed === undefined) {
    const answer = await classifyWithRetry(env, task, context, classifyAttempts);
    const rowQuantity = task.kind ? null : task.quantity ?? null;
    const spec = taskKindSpec(answer.kind);
    const quantity = [request.quantity ?? null, rowQuantity, answer.quantity].map((value) => inRangeQuantity(spec, value)).find((value) => value !== null) ?? null;
    return { kind: answer.kind, quantity, scale: answer.scale, source: "llm", goal: answer.goal };
  }
  const same = task.kind === fixed;
  return {
    kind: fixed,
    quantity: request.quantity ?? (same ? task.quantity ?? null : null),
    scale: same ? task.estimate_scale ?? null : null,
    source: same ? task.estimate_source ?? "table" : "table",
    goal: "",
  };
}

/** 完了した歩の合計が読んだときから変わっていたら、1回だけ読み直して保存する。保存するものが無ければ null。 */
async function saveSkeleton(db: Db, task: TaskWithSteps, estimate: ReturnType<typeof estimateFor>, settings: PlanSettings) {
  let current = task;
  for (const attempt of [1, 2]) {
    if (remainingSteps(current, estimate).steps.length === 0) return null;
    const outcome = await savePlan(db, current, estimate, settings);
    if (outcome === "saved") return current;
    if (outcome === "missing") throw new HttpError(404, "task_not_found");
    if (attempt === 2) throw new HttpError(409, "task_changed");
    current = await oneTask(db, task.id);
  }
  return null;
}

export interface PlanOptions {
  /** 類型が決まっていないタスクの分類を、失敗したときに試す回数の上限。 */
  classifyAttempts?: number;
  /** 本人が通話で口にした合計の分数。表の見積もりと大きく違うときだけ、倍率にして使う。 */
  statedMinutes?: number | null;
}

export async function decomposeIntoPlan(
  db: Db, env: Env, task: TaskWithSteps, request: DecomposeRequest, options: PlanOptions = {},
): Promise<void> {
  const context = await taskContext(db, task);
  const settings = await chooseSettings(env, task, request, context, options.classifyAttempts ?? 1);
  const spec = taskKindSpec(settings.kind);
  const weights = await loadWeights(db, settings.kind);
  let planned = settings;
  let estimate = estimateFor(spec, planned, weights);
  // 表の分数で合意しても承認済みの省略は残す。補正済みの案に同意したときは、同じ倍率を二度掛けない。
  const stated = options.statedMinutes ?? null;
  const tableScale = settings.source === "table" ? statedScale(stated, estimateFor(spec, planned, []).totalMinutes) : null;
  const scale = tableScale !== null && estimate.beforeActualsMinutes !== estimate.totalMinutes
    ? statedScale(stated, estimate.totalMinutes) : tableScale;
  if (scale !== null) {
    planned = { ...settings, scale, source: "stated" };
    estimate = estimateFor(spec, planned, weights);
  }
  const saved = await saveSkeleton(db, task, estimate, planned);
  if (saved === null) return;
  try {
    const suggestion = await suggestStepTitles(env, saved, estimate, context);
    await savePlan(db, await oneTask(db, task.id), estimate, { ...planned, goal: suggestion.goal }, suggestion.titles);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
  }
}

async function oneTask(db: Db, taskId: string): Promise<TaskWithSteps> {
  const [task] = await listTasks(db, `id=eq.${taskId}`);
  if (!task) throw new HttpError(404, "task_not_found");
  return task;
}

export const tasks = new Hono<AppEnv>()
  .get("/tasks", async (c) => {
    const db = c.var.db;
    const [categories, open, done] = await Promise.all([
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
      listTasks(db),
      listTasks(db, "status=eq.done&order=completed_at.desc&limit=30"),
    ]);
    return c.json({ categories, tasks: [...open, ...done] });
  })
  .get("/tasks/actuals", zValidator("query", actualsQuery), async (c) => {
    const { limit } = c.req.valid("query");
    const rows = await c.var.db.rpc("fm_task_actuals", { p_limit: limit }, taskActualRow.array());
    return c.json({ actuals: rows.map((row) => ({
      taskId: row.task_id,
      estimatedMinutes: row.estimated_minutes,
      actualMinutes: row.actual_minutes,
      sessions: row.sessions,
      completedAt: row.completed_at,
    })) });
  })
  .post("/tasks", zValidator("json", newTask), async (c) => {
    const input = c.req.valid("json");
    if (input.kind === undefined && input.quantity !== undefined) throw new HttpError(422, "kind_required");
    // 通知からの追加で応答だけ届かなかった場合は、本人の同じ通知で作った行を返す。
    if (input.source === "manual" && input.externalId && /^event-end-[a-f0-9-]{36}$/i.test(input.externalId)) {
      const [existing] = await listTasks(c.var.db, `external_id=eq.${input.externalId}`);
      if (existing) return c.json(existing);
    }
    const created = input.kind === undefined || input.kind === "auto"
      ? await createTask(c.var.db, input)
      : await createKindTask(c.var.db, input, input.kind);
    if (created.status === "open" && created.planned_at) {
      await syncAgreedStarts(c.var.db, c.env, c.var.user.userId).catch(() => undefined);
    }
    return c.json(created, 201);
  })
  .patch("/tasks/:id", zValidator("param", id), zValidator("json", taskPatch), async (c) => {
    const patch = c.req.valid("json");
    const values = {
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.categoryId === undefined ? {} : { category_id: patch.categoryId }),
      ...(patch.dueAt === undefined ? {} : { due_at: patch.dueAt }),
      ...(patch.goal === undefined ? {} : { goal: patch.goal }),
      ...(patch.load === undefined ? {} : { load: patch.load }),
      ...(patch.plannedAt === undefined ? {} : { planned_at: patch.plannedAt }),
    };
    const taskId = c.req.valid("param").id;
    if (patch.status === "done") {
      const planDate = planDateFor(new Date().toISOString(), c.env.TIME_ZONE);
      await c.var.db.rpc("fm_complete_task", { p_task_id: taskId, p_patch: { ...values, plan_date: planDate } }, z.unknown());
    } else {
      const changes = patch.status === undefined ? values : { ...values, status: patch.status, completed_at: null };
      if (Object.keys(changes).length > 0) await c.var.db.update("fm_tasks", `id=eq.${taskId}`, changes, taskRow);
    }
    if (patch.plannedAt !== undefined || patch.status !== undefined) await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    if (patch.status === "open") await markLinkedTeamTasksDoing(c.var.db, taskId);
    const task = await oneTask(c.var.db, taskId);
    if (patch.status === "done") await updateActualsWeight(c.var.db, task);
    return c.json(task);
  })
  .delete("/tasks/:id", zValidator("param", id), async (c) => {
    await c.var.db.remove("fm_tasks", `id=eq.${c.req.valid("param").id}`);
    await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    return c.body(null, 204);
  })
  .post("/tasks/:id/decompose", zValidator("param", id), async (c) => {
    const request = decomposeRequest.safeParse(await c.req.json().catch(() => ({})));
    if (!request.success) throw new HttpError(400, "invalid_input");
    const db = c.var.db;
    const task = await oneTask(db, c.req.valid("param").id);
    await decomposeIntoPlan(db, c.env, task, request.data);
    return c.json(await oneTask(db, task.id));
  })
  .patch("/steps/:id", zValidator("param", id), zValidator("json", z.object({ done: z.boolean() })), async (c) => {
    const db = c.var.db;
    const now = new Date().toISOString();
    const [step] = await db.rpc("fm_set_step_done", {
      p_step_id: c.req.valid("param").id,
      p_done_at: c.req.valid("json").done ? now : null,
      p_plan_date: planDateFor(now, c.env.TIME_ZONE),
    }, stepRow.array());
    if (!step) throw new HttpError(404, "step_not_found");
    const task = await oneTask(db, step.task_id);
    const allDone = task.fm_task_steps.every((item) => item.done_at !== null);
    if (allDone !== (task.status === "done")) {
      await db.update("fm_tasks", `id=eq.${task.id}`, {
        status: allDone ? "done" : "open",
        completed_at: allDone ? new Date().toISOString() : null,
      }, taskRow);
    }
    const result = await oneTask(db, task.id);
    if (result.planned_at && result.status !== task.status) await syncAgreedStarts(db, c.env, c.var.user.userId);
    if (allDone && task.status !== "done") await updateActualsWeight(db, result);
    return c.json(result);
  })
  .post("/categories", zValidator("json", z.object({
    name: z.string().trim().min(1).max(24),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  })), async (c) => {
    const db = c.var.db;
    const existing = await db.select("fm_categories", "select=*", categoryRow);
    const [category] = await db.upsert("fm_categories", "user_id,name", { ...c.req.valid("json"), position: existing.length }, categoryRow);
    return c.json(category, 201);
  })
  .delete("/categories/:id", zValidator("param", id), async (c) => {
    await c.var.db.remove("fm_categories", `id=eq.${c.req.valid("param").id}`);
    return c.body(null, 204);
  })
  .route("/", taskKinds);
