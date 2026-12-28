import { TASK_KINDS, planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { syncAgreedStarts } from "../planning/agreed-starts";
import { syncInboxRead, syncTaskContact } from "../calls/scheduling/task-contact";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory/memory-background";
import { categoryRow, stepRow, taskBrief, taskRow, type TaskWithTree } from "../models";
import { listTaskTrees, oneTask } from "../tasks/task-data";
import { decomposeTaskTree, taskSettings } from "../tasks/task-decomposition";
import { validAssumption } from "../tasks/task-questions";
import { markLinkedTeamTasksDoing } from "../groups/team-progress";
import { taskKinds } from "./task-kinds";
import { nodes } from "./task-nodes";
import { questions } from "./task-questions";

const id = z.object({ id: z.uuid() });
const timestamp = z.iso.datetime({ offset: true });

const newTask = z.object({
  title: z.string().trim().min(1).max(120),
  categoryId: z.uuid().nullable().default(null),
  dueAt: timestamp.nullable().default(null),
  plannedAt: timestamp.nullable().optional(),
  minutes: z.number().int().min(5).max(600).optional(),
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
  /** その作業を始めると決めた時刻。通知と、取りかかっていなければ15分後の電話に使う。 */
  plannedAt: timestamp.nullable().optional(),
});

const decomposeRequest = z.strictObject({
  force: z.boolean().optional(),
  assumptions: taskBrief.shape.assumptions.refine(values => values.every(validAssumption)).optional(),
  kind: z.enum([...TASK_KINDS, "auto"]).optional(),
  quantity: z.number().int().min(1).optional(),
});

async function startTree(db: Db, env: Env, task: TaskWithTree) {
  await decomposeTaskTree(db, env, task);
  return oneTask(db, task.id);
}

async function createTask(db: Db, env: Env, input: NewTask) {
  const { kind, quantity } = taskSettings(input);
  const inbox = input.status === "inbox" || input.source === "import" || input.source === "watch";
  const values = {
    title: input.title, category_id: input.categoryId, due_at: input.dueAt, planned_at: input.plannedAt,
    source: input.source, goal: input.goal, external_id: input.externalId, kind, quantity,
  };
  if (!inbox) {
    const taskId = await db.rpc("fm_create_open_task", { p_task: values }, z.uuid());
    return startTree(db, env, await oneTask(db, taskId));
  }
  const [task] = await db.insert("fm_tasks", { ...values, status: "inbox", decompose_failed: false }, taskRow.extend({ updated_at: timestamp }));
  if (!task) throw new HttpError(502, "database_error");
  return { ...task, fm_task_steps: [], fm_task_phases: [], fm_task_nodes: [], fm_task_questions: [] };
}

// 0.2.0 は種類を選んで追加した直後に、空の本文で自動的にもう一度分解を求める。
const FOLLOW_UP_MS = 60_000;
function isCreationFollowUp(task: TaskWithTree, request: z.infer<typeof decomposeRequest>) {
  const elapsed = Date.now() - Date.parse(task.created_at);
  return !request.force && !request.assumptions && !request.kind && !request.quantity && task.status === "open" && task.source === "manual"
    && !task.decompose_failed && elapsed >= 0 && elapsed < FOLLOW_UP_MS && task.fm_task_nodes.length > 0
    && task.fm_task_nodes.every(node => node.origin === "ai" && !node.done_at);
}

export const tasks = new Hono<AppEnv>()
  .get("/tasks", async (c) => {
    const db = c.var.db;
    const checkedAt = Date.now();
    const [categories, open, done] = await Promise.all([
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
      listTaskTrees(db, "status=neq.done&order=due_at.asc.nullslast,created_at.asc"),
      listTaskTrees(db, "status=eq.done&order=completed_at.desc&limit=30"),
    ]);
    await syncInboxRead(c.env, c.var.user.userId, checkedAt, open).catch(() => undefined);
    return c.json({ categories, tasks: [...open, ...done] });
  })
  .get("/tasks/:id{[0-9a-fA-F-]+}", zValidator("param", id), async (c) => c.json(await oneTask(c.var.db, c.req.valid("param").id)))
  .post("/tasks", zValidator("json", newTask), async (c) => {
    const input = c.req.valid("json");
    // 通知からの追加で応答だけ届かなかった場合は、本人の同じ通知で作った行を返す。
    if (input.source === "manual" && input.externalId && /^event-end-[a-f0-9-]{36}$/i.test(input.externalId)) {
      const [existing] = await listTaskTrees(c.var.db, `external_id=eq.${input.externalId}`);
      if (existing) return c.json(existing);
    }
    const created = await createTask(c.var.db, c.env, input);
    indexAfterSave(c);
    await syncTaskContact(c.var.db, c.env, c.var.user.userId, { changed: created }).catch(() => undefined);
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
    const before = patch.status === "open" ? await oneTask(c.var.db, taskId) : undefined;
    const accepting = before?.status === "inbox";
    if (patch.status === "done") {
      const planDate = planDateFor(new Date().toISOString(), c.env.TIME_ZONE);
      await c.var.db.rpc("fm_complete_task", { p_task_id: taskId, p_patch: { ...values, plan_date: planDate } }, z.unknown());
    } else if (accepting) {
      const [accepted] = await c.var.db.update("fm_tasks",
        `id=eq.${taskId}&status=eq.inbox&updated_at=eq.${encodeURIComponent(before.updated_at)}`,
        { ...values, status: "open", completed_at: null, decompose_failed: true }, taskRow);
      if (!accepted) throw new HttpError(409, "task_changed");
    } else {
      const changes = patch.status === undefined || before?.status === patch.status
        ? values : { ...values, status: patch.status, completed_at: null };
      if (Object.keys(changes).length > 0) await c.var.db.update("fm_tasks", `id=eq.${taskId}`, changes, taskRow);
    }
    if (patch.plannedAt !== undefined || patch.status !== undefined) await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    if (patch.status === "open") await markLinkedTeamTasksDoing(c.var.db, taskId);
    const task = await oneTask(c.var.db, taskId);
    const result = accepting ? await startTree(c.var.db, c.env, task) : task;
    if (patch.status !== undefined || patch.plannedAt !== undefined || (patch.dueAt !== undefined && result.planned_at)) {
      await syncTaskContact(c.var.db, c.env, c.var.user.userId, { changed: result });
    }
    if (patch.title !== undefined || patch.goal !== undefined || patch.status === "open" || patch.status === "inbox") {
      indexAfterSave(c);
    }
    return c.json(result);
  })
  .delete("/tasks/:id", zValidator("param", id), async (c) => {
    await c.var.db.remove("fm_tasks", `id=eq.${c.req.valid("param").id}`);
    await syncTaskContact(c.var.db, c.env, c.var.user.userId, { changed: c.req.valid("param").id });
    await syncAgreedStarts(c.var.db, c.env, c.var.user.userId);
    return c.body(null, 204);
  })
  .post("/tasks/:id/decompose", zValidator("param", id), async (c) => {
    const body = await c.req.text();
    const request = decomposeRequest.safeParse(body.trim() ? await c.req.json().catch(() => null) : {});
    if (!request.success) throw new HttpError(400, "invalid_input");
    const db = c.var.db;
    const task = await oneTask(db, c.req.valid("param").id);
    if (isCreationFollowUp(task, request.data)) return c.json(task);
    await decomposeTaskTree(db, c.env, task, request.data);
    indexAfterSave(c);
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
    if (result.status === "open" && !step.done_at) indexAfterSave(c);
    if (result.status !== task.status || result.planned_at) {
      await syncTaskContact(db, c.env, c.var.user.userId, { changed: result });
    }
    if (result.planned_at && result.status !== task.status) await syncAgreedStarts(db, c.env, c.var.user.userId);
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
  .route("/", nodes)
  .route("/", questions)
  .route("/", taskKinds);
