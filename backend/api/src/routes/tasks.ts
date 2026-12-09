import { planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import { categoryRow, stepRow, taskRow, taskWithSteps, type TaskWithSteps } from "../models";
import { askStructured } from "../openai";
import { splitMinutes } from "../pomodoro";
import { activeMemories } from "./memories";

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

const newTask = z.object({
  title: z.string().trim().min(1).max(120),
  categoryId: z.uuid().nullable().default(null),
  dueAt: timestamp.nullable().default(null),
  minutes: z.number().int().min(5).max(600).default(25),
  status: z.enum(["inbox", "open"]).default("open"),
  source: z.enum(["manual", "call", "watch", "import"]).default("manual"),
  goal: z.string().trim().max(200).default(""),
  externalId: z.string().min(1).max(200).nullable().default(null),
});
export type NewTask = z.infer<typeof newTask>;

const taskPatch = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  categoryId: z.uuid().nullable().optional(),
  dueAt: timestamp.nullable().optional(),
  goal: z.string().max(200).optional(),
  load: z.enum(["light", "normal", "heavy"]).optional(),
  status: z.enum(["inbox", "open", "done"]).optional(),
});

const decomposition = z.object({
  goal: z.string().describe("このタスクが終わったと言える状態を、数や形で確かめられる一文で"),
  load: z.enum(["light", "normal", "heavy"]),
  steps: z.array(z.object({
    title: z.string().describe("25分以内で終わる、動詞で始まる具体的な一歩"),
    minutes: z.number().int().min(5).max(25),
  })).min(1).max(12),
});

export async function listTasks(db: Db, filter = "status=neq.done"): Promise<TaskWithSteps[]> {
  const prepared = "fm_prep_requests(id,status,starts_at,step_title,result,result_links,result_next_step,completed_at)"
    + "&fm_prep_requests.status=eq.done&fm_prep_requests.order=completed_at.desc&fm_prep_requests.limit=3";
  return db.select("fm_tasks", `select=*,fm_task_steps(*),${prepared}&${filter}&order=due_at.asc.nullslast,created_at.asc`, taskWithSteps);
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

export async function createTask(db: Db, input: NewTask): Promise<TaskWithSteps> {
  const [task] = await db.insert("fm_tasks", {
    title: input.title,
    category_id: input.categoryId,
    due_at: input.dueAt,
    status: input.status,
    source: input.source,
    goal: input.goal,
    external_id: input.externalId,
  }, taskRow);
  if (!task) throw new HttpError(502, "database_error");
  const steps = await db.insert("fm_task_steps", initialTaskSteps(task.id, input.title, input.minutes), stepRow);
  return { ...task, fm_task_steps: steps };
}

export interface DecomposeContext {
  /** 本人について長く覚えていること（授業・研究・やり方の好みなど）。 */
  memories: string[];
  category: string | null;
  /** 通話などで見積もった合計の分数。分かっていれば、一歩の合計をこれに合わせる。 */
  totalMinutes?: number | null;
}

/** タスクを25分以内の一歩に分け、まだ終わっていない一歩を置き換える。終わった一歩は残す。 */
export async function decomposeTask(
  db: Db, env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_MODEL">, task: TaskWithSteps, context: DecomposeContext,
): Promise<void> {
  const result = await askStructured(env, {
    name: "task_decomposition",
    schema: decomposition,
    system: [
      "あなたは学生や若手の仕事の段取りを手伝う。",
      "渡されたタスクを、1つ25分以内で終わる具体的な一歩に分ける。",
      "memories は本人について覚えていること（授業・ゼミ・研究テーマ・宿題の出し方・やり方の好みなど）。タスクに関係するものがあれば、その授業や研究の中身に触れた一歩にする。",
      "「関連する資料に目を通す」「情報を集める」「全体を見直す」のような、どのタスクにも当てはまる一般論の一歩は書かない。何を、どれだけやるかが分かる一歩にする。",
      "最初の一歩は、すぐ始められる小さなものにする。",
      "currentGoal があれば、その内容を保ってゴールにする。totalMinutes があれば、一歩の合計をおよそその分数にする。",
      "ゴールは、終わったかどうかを本人が確かめられる形（枚数、項目数、提出など）で書く。",
      "健康や体調についての助言は書かない。",
    ].join("\n"),
    user: JSON.stringify({
      title: task.title,
      dueAt: task.due_at,
      currentGoal: task.goal,
      category: context.category,
      totalMinutes: context.totalMinutes ?? null,
      memories: context.memories,
    }),
  });
  await db.remove("fm_task_steps", `task_id=eq.${task.id}&done_at=is.null`);
  const kept = task.fm_task_steps.filter((step) => step.done_at !== null).length;
  await db.insert("fm_task_steps", result.steps.map((step, index) => ({
    task_id: task.id,
    title: step.title.slice(0, 120),
    minutes: step.minutes,
    position: kept + index,
  })), stepRow);
  await db.update("fm_tasks", `id=eq.${task.id}`, { goal: (task.goal || result.goal).slice(0, 200), load: result.load }, taskRow);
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
  .post("/tasks", zValidator("json", newTask), async (c) => c.json(await createTask(c.var.db, c.req.valid("json")), 201))
  .patch("/tasks/:id", zValidator("param", id), zValidator("json", taskPatch), async (c) => {
    const patch = c.req.valid("json");
    const values = {
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.categoryId === undefined ? {} : { category_id: patch.categoryId }),
      ...(patch.dueAt === undefined ? {} : { due_at: patch.dueAt }),
      ...(patch.goal === undefined ? {} : { goal: patch.goal }),
      ...(patch.load === undefined ? {} : { load: patch.load }),
    };
    const taskId = c.req.valid("param").id;
    if (patch.status === "done") {
      await c.var.db.rpc("fm_complete_task", { p_task_id: taskId, p_patch: values }, z.unknown());
    } else {
      const changes = patch.status === undefined ? values : { ...values, status: patch.status, completed_at: null };
      if (Object.keys(changes).length > 0) await c.var.db.update("fm_tasks", `id=eq.${taskId}`, changes, taskRow);
    }
    return c.json(await oneTask(c.var.db, taskId));
  })
  .delete("/tasks/:id", zValidator("param", id), async (c) => {
    await c.var.db.remove("fm_tasks", `id=eq.${c.req.valid("param").id}`);
    return c.body(null, 204);
  })
  .post("/tasks/:id/decompose", zValidator("param", id), async (c) => {
    const db = c.var.db;
    const task = await oneTask(db, c.req.valid("param").id);
    const [{ long }, category] = await Promise.all([
      activeMemories(db, new Date().toISOString()),
      task.category_id ? db.select("fm_categories", `select=*&id=eq.${task.category_id}`, categoryRow) : Promise.resolve([]),
    ]);
    await decomposeTask(db, c.env, task, { memories: long.map((memory) => memory.body), category: category[0]?.name ?? null });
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
    return c.json(await oneTask(db, task.id));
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
  });
