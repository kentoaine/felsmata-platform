import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { buildCallVariables } from "../call-context";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import { callItemRow, callRow, categoryRow, memoryRow, taskRow, type CallItemRow } from "../models";
import { askStructured } from "../openai";
import { logUpstreamStatus } from "../upstream-log";
import { capture } from "./capture";
import { dayInput, todaysPlan } from "./plan";
import { loadProfile } from "./profile";
import { createTask, listTasks } from "./tasks";

const ELEVENLABS = "https://api.elevenlabs.io/v1/convai";
const CATEGORY_COLORS = ["#3EC5AD", "#887DDD", "#7491D0", "#C94EB9", "#E97660"];
const SHORT_MEMORY_DAYS = 7;
const PLAN_MEMORY_DAYS = 2;
const DAY_MS = 86_400_000;
const MAX_NOTED_ITEMS = 30;
const MAX_EXTRACTED_ITEMS = 20;

const id = z.object({ id: z.uuid() });

const startCall = dayInput.extend({
  kind: z.enum(["morning", "evening", "checkin", "manual"]),
  localMemories: z.array(z.string().max(300)).max(12).default([]),
});

const notedItem = z.object({
  group: z.enum(["task", "plan", "memory"]),
  title: z.string().trim().min(1).max(200),
});
const confirmedItem = callItemRow.pick({ item_group: true, title: true });

const finishCall = z.object({
  conversationId: z.string().min(1).max(120).nullable().default(null),
  noted: notedItem.array().max(MAX_NOTED_ITEMS).default([]),
  transcript: z.string().max(40_000).default(""),
});

const extraction = z.object({
  summary: z.string().describe("次の通話の冒頭で使う、決まったことと気がかりの要約。200字以内"),
  items: z.array(z.object({
    group: z.enum(["task", "plan", "memory"]).describe("task=新しくやること / plan=予定や締切の置き直し / memory=次回以降も覚えておく本人の事情や好み"),
    title: z.string().describe("画面に1行で出す短い文"),
    minutes: z.number().int().min(5).max(600).nullable().describe("task のときの見積もり（分）"),
    dueAt: z.string().nullable().describe("締切や新しい日時。ISO 8601、オフセット付き。分からなければ null"),
    category: z.string().nullable().describe("task の区分、または memory で新しく出てきた区分の名前"),
    goal: z.string().nullable().describe("task が終わったと言える状態"),
    taskTitle: z.string().nullable().describe("plan のとき、動かす既存タスクの名前"),
    lasting: z.boolean().describe("memory のとき、1週間より長く覚えておくべきなら true"),
  })).max(MAX_EXTRACTED_ITEMS),
});
type Extracted = z.infer<typeof extraction>["items"][number];

const conversation = z.object({
  status: z.string(),
  transcript: z.array(z.object({ role: z.string(), message: z.string().nullish() })),
});

async function elevenLabs<S extends z.ZodType>(env: Env, path: string, schema: S): Promise<z.infer<S>> {
  const response = await fetch(`${ELEVENLABS}/${path}`, { headers: { "xi-api-key": env.ELEVENLABS_API_KEY } });
  if (!response.ok) {
    logUpstreamStatus("ElevenLabs", "conversation_token", response.status);
    throw new HttpError(502, "voice_service_error");
  }
  return schema.parse(await response.json());
}

/**
 * 通話直後は ElevenLabs 側の記録がまだ無いことがある。記録が取れない・読めないときは空を返し、端末が持っている記録を使う。
 * ここで失敗しても、通話の内容を捨てない。
 */
async function transcriptOf(env: Env, conversationId: string | null): Promise<string> {
  if (!conversationId) return "";
  const response = await fetch(`${ELEVENLABS}/conversations/${encodeURIComponent(conversationId)}`, {
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY },
  });
  if (!response.ok) {
    logUpstreamStatus("ElevenLabs", "conversation", response.status);
    return "";
  }
  const data = conversation.safeParse(await response.json());
  if (!data.success) return "";
  return data.data.transcript
    .filter((turn) => turn.message)
    .map((turn) => `${turn.role === "agent" ? "キャラクター" : "本人"}: ${turn.message ?? ""}`)
    .join("\n");
}

function detailOf(item: Extracted): Record<string, unknown> {
  return {
    minutes: item.minutes, dueAt: item.dueAt, category: item.category, goal: item.goal, taskTitle: item.taskTitle, lasting: item.lasting,
  };
}

function titleKey(title: string): string {
  return title.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

function itemKey(group: CallItemRow["item_group"], title: string): string {
  return `${group}:${titleKey(title)}`;
}

const itemDetail = z.object({
  minutes: z.number().int().nullable().default(null),
  dueAt: z.iso.datetime({ offset: true }).nullable().catch(null).default(null),
  category: z.string().nullable().default(null),
  goal: z.string().nullable().default(null),
  taskTitle: z.string().nullable().default(null),
  lasting: z.boolean().default(false),
});

async function categoryId(db: Db, name: string | null): Promise<string | null> {
  const trimmed = name?.trim().slice(0, 24);
  if (!trimmed) return null;
  const existing = await db.select("fm_categories", "select=*&order=position.asc", categoryRow);
  const found = existing.find((category) => category.name === trimmed);
  if (found) return found.id;
  const [created] = await db.insert("fm_categories", {
    name: trimmed,
    color: CATEGORY_COLORS[existing.length % CATEGORY_COLORS.length],
    position: existing.length,
  }, categoryRow);
  return created?.id ?? null;
}

async function applyItem(db: Db, item: CallItemRow, now: number): Promise<void> {
  const detail = itemDetail.parse(item.detail);
  const expires = (days: number) => new Date(now + days * DAY_MS).toISOString();
  if (item.item_group === "task") {
    const task = await createTask(db, {
      title: item.title.slice(0, 120),
      categoryId: await categoryId(db, detail.category),
      dueAt: detail.dueAt,
      minutes: detail.minutes ?? 25,
      status: "open",
      source: "call",
    });
    if (detail.goal) await db.update("fm_tasks", `id=eq.${task.id}`, { goal: detail.goal.slice(0, 200) }, taskRow);
    return;
  }
  if (item.item_group === "plan") {
    const open = await listTasks(db, "status=eq.open");
    const target = open.find((task) => task.title === detail.taskTitle);
    if (target && detail.dueAt) await db.update("fm_tasks", `id=eq.${target.id}`, { due_at: detail.dueAt }, taskRow);
    await db.insert("fm_memories", {
      call_id: item.call_id, kind: "short", body: item.title.slice(0, 400), expires_at: expires(PLAN_MEMORY_DAYS),
    }, memoryRow);
    return;
  }
  await categoryId(db, detail.category);
  await db.insert("fm_memories", {
    call_id: item.call_id,
    kind: detail.lasting ? "long" : "short",
    body: item.title.slice(0, 400),
    expires_at: detail.lasting ? null : expires(SHORT_MEMORY_DAYS),
  }, memoryRow);
}

export const calls = new Hono<AppEnv>()
  .post("/calls", zValidator("json", startCall), async (c) => {
    const db = c.var.db;
    const input = c.req.valid("json");
    const nowIso = new Date(Date.parse(input.now)).toISOString();
    const [profile, { plan, tasks, currentWindow }, categories, recent, memories, token] = await Promise.all([
      loadProfile(db, c.var.user.userId),
      todaysPlan(db, c.env, c.var.user.userId, input),
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
      db.select("fm_calls", "select=*&summary=neq.&order=started_at.desc&limit=3", callRow),
      db.select("fm_memories", `select=*&or=(expires_at.is.null,expires_at.gt.${nowIso})&order=created_at.desc&limit=24`, memoryRow),
      elevenLabs(c.env, `conversation/token?agent_id=${encodeURIComponent(c.env.ELEVENLABS_AGENT_ID)}`, z.object({ token: z.string() })),
    ]);
    const [call] = await db.insert("fm_calls", { kind: input.kind }, callRow);
    if (!call) throw new HttpError(502, "database_error");
    return c.json({
      callId: call.id,
      conversationToken: token.token,
      variables: buildCallVariables({
        kind: input.kind,
        now: input.now,
        timeZone: c.env.TIME_ZONE,
        profile,
        plan,
        currentWindow,
        tasks,
        categories: categories.map((category) => category.name),
        recentSummaries: recent.map((item) => item.summary),
        memories,
        localMemories: input.localMemories,
      }),
    }, 201);
  })
  .post("/calls/:id/finish", zValidator("param", id), zValidator("json", finishCall), async (c) => {
    const db = c.var.db;
    const callId = c.req.valid("param").id;
    const input = c.req.valid("json");
    const [[started], categories, open, confirmed] = await Promise.all([
      db.select("fm_calls", `select=*&id=eq.${callId}`, callRow),
      db.select("fm_categories", "select=*", categoryRow),
      listTasks(db, "status=eq.open"),
      db.select("fm_call_items", `select=item_group,title&call_id=eq.${callId}&accepted=not.is.null`, confirmedItem),
    ]);
    if (!started) throw new HttpError(404, "call_not_found");
    if (started.ended_at) {
      // 端末が応答を受け取れずにやり直してきたとき。抽出を繰り返さず、まだ確かめていない項目を返す。
      const items = await db.select("fm_call_items", `select=*&call_id=eq.${callId}&accepted=is.null&order=created_at.asc`, callItemRow);
      return c.json({ call: started, items, transcript: "" });
    }
    const transcript = (await transcriptOf(c.env, input.conversationId).catch(() => "")) || input.transcript;
    if (!transcript.trim() && input.noted.length === 0 && confirmed.length === 0) throw new HttpError(422, "call_empty");
    const confirmedKeys = new Set(confirmed.map((item) => itemKey(item.item_group, item.title)));
    const noted = input.noted.filter((item) => !confirmedKeys.has(itemKey(item.group, item.title)));
    const result = await askStructured(c.env, {
      name: "call_outcome",
      schema: extraction,
      system: [
        "通話の記録から、本人があとで確認して反映するものを取り出す。",
        "通話の中で合意したこと、本人が口にしたやること・締切・事情だけを取り出す。話に出ていないことを作らない。",
        "すでにあるタスクと同じものは task に入れない。締切や日時の置き直しは plan に入れる。",
        "体調について診断や原因の断定になる文は書かない。",
        `いまの日時: ${new Date().toISOString()}（表示は Asia/Tokyo）`,
        `いまある区分: ${categories.map((category) => category.name).join("、") || "なし"}`,
        `いまあるタスク: ${open.map((task) => task.title).join("、") || "なし"}`,
        `すでに本人が確認した項目（同じ内容をもう一度出さない）: ${confirmed.map((item) => `${item.item_group}:${item.title}`).join(" / ") || "なし"}`,
        `通話中に拾ったメモ（title を変えずに items に含める）: ${noted.map((item) => `${item.group}:${item.title}`).join(" / ") || "なし"}`,
      ].join("\n"),
      user: transcript || "（文字起こしなし）",
    }).catch((error: unknown) => {
      if (noted.length > 0 && error instanceof HttpError && ["model_error", "model_output_invalid"].includes(error.code)) {
        return { degradedReason: error.code, items: [] };
      }
      throw error;
    });
    const rows = result.items.map((item) => ({
      call_id: callId, item_group: item.group, title: item.title.trim().slice(0, 200), detail: detailOf(item),
    })).filter((row) => row.title.length > 0 && !confirmedKeys.has(itemKey(row.item_group, row.title)));
    const rowKeys = new Set(rows.map((row) => itemKey(row.item_group, row.title)));
    // モデルが title を言い換えた同じ内容は見分けられず、メモと2行になって残る。
    const modelTitles = new Set(result.items.map((item) => titleKey(item.title)));
    const openTitles = new Set("summary" in result ? open.map((task) => titleKey(task.title)) : []);
    const floor = noted.filter((item) => !modelTitles.has(titleKey(item.title))
      && !(item.group === "task" && openTitles.has(titleKey(item.title))));
    for (const item of floor) {
      const key = itemKey(item.group, item.title);
      if (rowKeys.has(key)) continue;
      rows.push({ call_id: callId, item_group: item.group, title: item.title, detail: itemDetail.parse({}) });
      rowKeys.add(key);
    }
    await db.remove("fm_call_items", `call_id=eq.${callId}&accepted=is.null`);
    const items = rows.length > 0 ? await db.insert("fm_call_items", rows, callItemRow) : [];
    let call = started;
    if ("summary" in result) {
      const [ended] = await db.update("fm_calls", `id=eq.${callId}`, {
        ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
        ended_at: new Date().toISOString(),
        ...("summary" in result ? { summary: result.summary.slice(0, 400) } : {}),
      }, callRow);
      if (!ended) throw new HttpError(404, "call_not_found");
      call = ended;
    }
    const degraded = "degradedReason" in result ? { degraded: true, degradedReason: result.degradedReason } : {};
    return c.json({ call, items, transcript, ...degraded });
  })
  .post("/calls/:id/apply", zValidator("param", id), zValidator("json", z.object({
    acceptedIds: z.uuid().toLowerCase().array().max(MAX_NOTED_ITEMS + MAX_EXTRACTED_ITEMS),
  })), async (c) => {
    const db = c.var.db;
    const callId = c.req.valid("param").id;
    const ids = [...new Set(c.req.valid("json").acceptedIds)];
    const known = new Set((await db.select("fm_call_items", `select=*&call_id=eq.${callId}`, callItemRow)).map((item) => item.id));
    if (ids.some((itemId) => !known.has(itemId))) throw new HttpError(409, "call_items_changed");
    const selected = `id=in.(${ids.join(",")})`;
    // 反映する前に accepted を取る。再送では取れる行が無く、同じ項目を二度反映しない。
    const claimed = ids.length > 0
      ? await db.update("fm_call_items", `call_id=eq.${callId}&accepted=not.is.true&${selected}`, { accepted: true }, callItemRow)
      : [];
    const now = Date.now();
    for (const [index, item] of claimed.entries()) {
      try {
        await applyItem(db, item, now);
      } catch (error) {
        const pending = claimed.slice(index).map((row) => row.id).join(",");
        await db.update("fm_call_items", `call_id=eq.${callId}&id=in.(${pending})`, { accepted: null }, callItemRow).catch(() => []);
        throw error;
      }
    }
    await db.update("fm_call_items", `call_id=eq.${callId}&accepted=is.null`, { accepted: false }, callItemRow);
    await db.update("fm_calls", `id=eq.${callId}&ended_at=is.null`, { ended_at: new Date(now).toISOString() }, callRow);
    const applied = ids.length > 0
      ? await db.select("fm_call_items", `select=id&call_id=eq.${callId}&accepted=is.true&${selected}`, callItemRow.pick({ id: true }))
      : [];
    return c.json({ applied: applied.length });
  })
  .get("/calls", async (c) => {
    const recent = await c.var.db.select("fm_calls", "select=*&order=started_at.desc&limit=20", callRow);
    return c.json({ calls: recent });
  })
  .route("/capture", capture);
