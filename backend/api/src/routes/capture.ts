import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { stepRow, taskRow, taskWithSteps, type TaskWithSteps } from "../models";
import { askStructured } from "../openai";
import { initialTaskSteps } from "./tasks";

const MAX_TASKS = 10;
const input = z.object({ transcript: z.string().trim().min(1).max(20_000), captureId: z.uuid().optional() });
const estimatedMinutes = z.number().int().min(5).max(600);
const candidate = z.object({ title: z.string(), minutes: estimatedMinutes, dueAt: z.string().nullable() });
const dueAt = z.iso.datetime({ offset: true }).nullable().catch(null);

function extract(env: Env, transcript: string) {
  return askStructured(env, {
    name: "capture_tasks",
    schema: z.object({ tasks: z.array(candidate).max(MAX_TASKS) }),
    system: [
      "授業や打ち合わせの録音の文字起こしから、本人がやることになった作業だけを取り出す。",
      "他の人の作業、雑談、すでに終わったことは入れない。話に出ていない締切を作らない。",
      `いまの日時: ${new Date().toISOString()}（締切は Asia/Tokyo のオフセット付き ISO 8601）`,
    ].join("\n"),
    user: transcript,
  });
}

async function taskIdPrefix(userId: string, captureId: string) {
  const hex = await sha256Hex(`watch-capture:${userId}:${captureId.toLowerCase()}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 31)}`;
}

async function uniqueCandidates(env: Env, transcript: string) {
  const result = await extract(env, transcript);
  const unique = new Map<string, z.infer<typeof candidate>>();
  for (const task of result.tasks) {
    const title = Array.from(task.title.trim().normalize("NFC")).slice(0, 120).join("");
    if (!title) throw new HttpError(502, "model_output_invalid");
    if (!unique.has(title)) unique.set(title, task);
  }
  return unique;
}

type EstimatedTask = { id: string; title: string; minutes: number };

async function insertCaptureSteps(db: Db, tasks: TaskWithSteps[], estimates: EstimatedTask[]) {
  const rows = estimates.flatMap((task) => initialTaskSteps(task.id, task.title, task.minutes).map((step) => ({
    ...step,
    // 先頭ステップの主キーを固定し、同時に再試行されても一方の一括 INSERT だけを確定する。
    id: step.position === 0 ? task.id : crypto.randomUUID(),
  })));
  const steps = await db.insert("fm_task_steps", rows, stepRow);
  if (steps.length !== rows.length) throw new HttpError(502, "database_error");
  const minutesById = new Map(estimates.map((task) => [task.id, task.minutes]));
  return tasks.map((task) => {
    const minutes = minutesById.get(task.id);
    if (minutes === undefined) return task;
    const saved = steps.filter((step) => step.task_id === task.id).sort((a, b) => a.position - b.position);
    return { ...task, minutes, fm_task_steps: saved };
  });
}

async function estimateMissingSteps(env: Env, transcript: string, missing: TaskWithSteps[]) {
  const result = await askStructured(env, {
    name: "capture_step_minutes",
    schema: z.object({ minutes: z.array(estimatedMinutes).length(missing.length) }),
    system: "文字起こしをもとに、一覧の各タスクに必要な作業時間を分単位で見積もってください。一覧の順番で1件につき1つ返してください。",
    user: JSON.stringify({ transcript, titles: missing.map((task) => task.title) }),
  });
  return missing.map((task, index) => {
    const minutes = result.minutes[index];
    if (minutes === undefined) throw new HttpError(502, "model_output_invalid");
    return { id: task.id, title: task.title, minutes };
  });
}

async function extractToInbox(db: Db, env: Env, userId: string, captureId: string, transcript: string) {
  const prefix = await taskIdPrefix(userId, captureId);
  const idFor = (index: number) => prefix + index.toString(16);
  const ids = Array.from({ length: MAX_TASKS }, (_, index) => idFor(index));
  const savedTasks = async () => {
    const tasks = await db.select(
      "fm_tasks", `select=*,fm_task_steps(*)&source=eq.watch&id=in.(${ids.join(",")})&order=id.asc&fm_task_steps.order=position.asc`, taskWithSteps,
    );
    return tasks.map((task) => ({
      ...task, minutes: task.fm_task_steps.reduce((sum, step) => sum + step.minutes, 0),
    }));
  };
  const existing = await savedTasks();
  try {
    if (existing.length > 0) {
      const missing = existing.filter((task) => task.fm_task_steps.length === 0);
      if (missing.length === 0) return existing;
      return await insertCaptureSteps(db, existing, await estimateMissingSteps(env, transcript, missing));
    }
    const unique = await uniqueCandidates(env, transcript);
    if (unique.size === 0) return [];
    const estimates = Array.from(unique, ([title, task], index) => ({
      id: idFor(index), title, due_at: dueAt.parse(task.dueAt), minutes: task.minutes,
    }));
    const rows = estimates.map(({ id, title, due_at }) => ({ id, title, due_at, status: "inbox", source: "watch" }));
    const created = await db.insert("fm_tasks", rows, taskRow);
    if (created.length !== rows.length) throw new HttpError(502, "database_error");
    return await insertCaptureSteps(db, created.map((task) => ({ ...task, fm_task_steps: [] })), estimates);
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 409)) throw error;
    const saved = await savedTasks();
    if (saved.length === 0 || saved.some((task) => task.fm_task_steps.length === 0)) throw error;
    return saved;
  }
}

export const capture = new Hono<AppEnv>()
  .post("/extract", zValidator("json", input), async (c) => {
    const { transcript, captureId } = c.req.valid("json");
    if (!captureId) return c.json(await extract(c.env, transcript));
    const createdTasks = await extractToInbox(c.var.db, c.env, c.var.user.userId, captureId, transcript);
    return c.json({ createdTasks });
  });
