import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import type { Env } from "../env";
import { sha256Hex } from "../hash";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory-background";
import { taskWithSteps } from "../models";
import { askStructured } from "../openai";

const MAX_TASKS = 10;
const input = z.object({ transcript: z.string().trim().min(1).max(20_000), captureId: z.uuid().optional() });
const candidate = z.object({ title: z.string(), dueAt: z.string().nullable() });
const dueAt = z.iso.datetime({ offset: true }).nullable().catch(null);

function extract(env: Env, transcript: string) {
  return askStructured(env, {
    name: "capture_tasks",
    schema: z.object({ tasks: z.array(candidate).max(MAX_TASKS) }),
    system: [
      "授業や打ち合わせの録音の文字起こしから、本人がやることになった作業だけを取り出す。",
      "他の人の作業、雑談、すでに終わったことは入れない。話に出ていない締切を作らない。時間の見積もりは書かない。",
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

async function extractToInbox(db: Db, env: Env, userId: string, captureId: string, transcript: string) {
  const prefix = await taskIdPrefix(userId, captureId);
  const idFor = (index: number) => prefix + index.toString(16);
  const ids = Array.from({ length: MAX_TASKS }, (_, index) => idFor(index));
  const savedTasks = () => db.select(
    "fm_tasks", `select=*,fm_task_steps(*)&source=eq.watch&id=in.(${ids.join(",")})&order=id.asc&fm_task_steps.order=position.asc`, taskWithSteps,
  );
  const [processed] = await db.select(
    "fm_captures", `select=capture_id&capture_id=eq.${captureId}`, z.object({ capture_id: z.uuid() }),
  );
  if (processed) return savedTasks();

  // 旧形式には処理済みの記録がない。同じ録音のタスクが残っていれば、その内訳を引き継ぐ。
  const existing = await savedTasks();
  const candidates = existing.length ? [] : Array.from(await uniqueCandidates(env, transcript), ([title, task], index) => ({
    id: idFor(index), title, due_at: dueAt.parse(task.dueAt),
  }));
  await db.rpc("fm_save_capture", {
    p_capture_id: captureId,
    p_tasks: candidates,
    p_steps: [],
  }, z.boolean());
  return savedTasks();
}

export const capture = new Hono<AppEnv>()
  .post("/extract", zValidator("json", input), async (c) => {
    const { transcript, captureId } = c.req.valid("json");
    if (!captureId) return c.json(await extract(c.env, transcript));
    const createdTasks = await extractToInbox(c.var.db, c.env, c.var.user.userId, captureId, transcript);
    if (createdTasks.length) indexAfterSave(c);
    return c.json({ createdTasks });
  });
