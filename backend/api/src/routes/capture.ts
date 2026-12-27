import { addDays, localDate } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { confirmedTime, taskSpeech } from "../calls/call-task-speech";
import type { Db } from "../db";
import type { Env } from "../env";
import { derivedIds } from "../hash";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory/memory-background";
import { taskWithSteps } from "../models";
import { askStructured } from "../ai/openai";

const MAX_TASKS = 10;
const ZONE = "Asia/Tokyo";
const input = z.object({
  transcript: z.string().trim().min(1).max(20_000),
  captureId: z.uuid().optional(),
  recordedOn: z.iso.date().optional(),
});
type Recording = Omit<z.infer<typeof input>, "captureId">;
const candidate = z.object({ title: z.string(), dueAt: z.string().nullable() });
const deadline = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.date().transform(day => `${day}T23:59:00+09:00`),
]).nullable().catch(null);

async function extract(env: Env, { transcript, recordedOn }: Recording) {
  const day = recordedOn ?? localDate(Date.now(), ZONE);
  const isoWeekday = new Date(day).getUTCDay() || 7;
  const result = await askStructured(env, {
    name: "capture_tasks",
    schema: z.object({ tasks: z.array(candidate).max(MAX_TASKS) }),
    system: [
      "音声メモや授業、打ち合わせの文字起こしから、日時がなくても本人がやると決めた作業だけを取り出す。",
      "他の人の作業、雑談、提案だけのこと、すでに終わったことは入れない。時間の見積もりは書かない。",
      "題名には作業の対象と範囲を残す。動画の字幕だけ、SNSの下書きまで、課題の提出だけ、論文紹介か進捗報告かなど、話した区別を省かず、本人が頼んでいない工程は足さない。",
      "同じ作業を本人が言い直したら、最後に決めた内容だけを1件にまとめる。撤回した作業は除き、締切だけを取り消したら作業は残す。",
      `相対日付は録音日が基準（${ZONE}）。今日=${day}、明日=${addDays(day, 1)}、来週の月曜=${addDays(day, 8 - isoWeekday)}。`,
      "dueAt はその作業の締切だけ。同じ文に開始と締切があれば締切の方を使う。別の作業の締切や予定の終了は使わない。日だけなら YYYY-MM-DD、時刻まで決めたら +09:00 付き ISO 8601。",
      "締切がない、開始時刻や予定を話しただけ、または「来週」のように日が決まらない場合は dueAt を null にする。",
    ].join("\n"),
    user: transcript,
  });
  const decision = taskSpeech(transcript.split("\n"), result.tasks.map(task => task.title), day, ZONE);
  return { tasks: result.tasks.flatMap(({ title, dueAt }) => {
    const spoken = decision(title);
    return spoken?.cancelled ? [] : [{ title, dueAt: confirmedTime(deadline.parse(dueAt), spoken?.dueAt, ZONE, "dueAt") }];
  }) };
}

async function uniqueCandidates(env: Env, recording: Recording) {
  const result = await extract(env, recording);
  const unique = new Map<string, z.infer<typeof candidate>>();
  for (const task of result.tasks) {
    const title = Array.from(task.title.trim().normalize("NFC")).slice(0, 120).join("");
    if (!title) throw new HttpError(502, "model_output_invalid");
    unique.set(title, task);
  }
  return unique;
}

async function extractToInbox(db: Db, env: Env, userId: string, captureId: string, recording: Recording) {
  const idFor = await derivedIds(`watch-capture:${userId}:${captureId.toLowerCase()}`);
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
  const candidates = existing.length ? [] : Array.from(await uniqueCandidates(env, recording), ([title, task], index) => ({
    id: idFor(index), title, due_at: task.dueAt,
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
    const { captureId, ...recording } = c.req.valid("json");
    if (!captureId) return c.json(await extract(c.env, recording));
    const createdTasks = await extractToInbox(c.var.db, c.env, c.var.user.userId, captureId, recording);
    if (createdTasks.length) indexAfterSave(c);
    return c.json({ createdTasks });
  });
