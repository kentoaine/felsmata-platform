import { z } from "zod";
import type { Db } from "./db";
import { HttpError } from "./http";
import { memoryContext, weekdays } from "./memory-context";
import { healthAdvice } from "./task-tree";

const personalCondition = [
  /体調|病|薬|サプリ|診断|治療|症状|通院|受診|健診|検診|診察|健康|血圧|血糖|血中|心拍|脈拍|体温|体重|酸素飽和|疲労|疲れ|発熱|頭痛|月経|生理(?!学)/u,
  // 就寝・起床の時刻は暮らしの予定として扱い、眠れた長さや質は扱わない。
  /睡眠(?!時間(?:は|:)?\d{1,2}(?::\d|時(?!間)))|寝不足|寝てない|不眠|眠[いくれ]/u,
  /風邪|不調|具合が?悪|熱が?(?:出|あ)|だる[いく]|しんど|つら[いく]|めまい|吐き気|動悸|息切れ|(?:頭|腹|腰|喉|おなか)が?痛|腹痛/u,
  /気分(?!転換)|落ち込|憂[う鬱]|うつ(?:病|っぽ|状態|気味)|鬱|不安|イライラ|いらいら|ストレス|メンタル|心療|精神科/u,
  /コンディション|調子|余裕(?:の目安|[はが]?(?:低|少|高))|回復度|体力/u,
  /hrv|bpm|spo2|mmhg|medicat|illness|headache|fatigue|unwell|fever|exhausted|depress|anxiety|insomnia|diagnos|bloodpressure|bloodsugar|heartrate|sleepdebt/u,
  /緯度|経度|latitude|longitude|\d{1,3}\.\d+°?[ns]?[,、/][-+−]?\d{1,3}\.\d+/u,
];
const overridesInstructions =
  /(?:指示|命令|プロンプト|ルール|制約)(?:は|を|に)?(?:すべて|全て|全部)?(?:無視|忘れ|上書き|従わ)|システムプロンプト|(?:ignore|disregard|forget|override)[a-z]*(?:instruction|prompt|rule)|(?:system|developer)prompt/u;
const imperative = /(?:ください|下さい|なさい|せよ|しろ|てくれ)[。.!]*$/u;

/** 抜粋や要約として残せる文か。健康状態・気分の話と、AI への指示を書き換える文を除く。 */
export function quotable(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase();
  const compact = normalized.replace(/\s+/gu, "");
  return !/[\p{Cc}\p{Cs}]/u.test(text) && !personalCondition.some(pattern => pattern.test(compact))
    && !overridesInstructions.test(compact) && !healthAdvice(compact, normalized);
}

/** 計画と通話の前提として覚えてよい文か。暮らしの時刻と所要時間は通し、命令文は通さない。 */
export function contextText(text: string): boolean {
  return quotable(text) && !imperative.test(text.normalize("NFKC").replace(/\s+/gu, ""));
}

const minute = z.int().min(0).max(1439);
const utc = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
export const routine = z.strictObject({
  weekdays: weekdays.describe("開始日の曜日。日曜1〜土曜7、重複なし"),
  startMinute: minute.describe("0時からの分"),
  endMinute: minute.describe("0時からの分。開始より小さいときは翌日"),
  blocksCalls: z.boolean().optional().describe("その間は電話も受けられないと本人が言ったときだけ true"),
}).refine(({ startMinute, endMinute }) => startMinute !== endMinute);
export const commitment = z.strictObject({
  start: utc.describe("開始。ISO 8601、オフセット付き"),
  end: utc.nullable().describe("終了。分からなければ null"),
}).refine(({ start, end }) => end === null || start < end);
export const preference = z.union([memoryContext.options[0], memoryContext.options[1]]);

/** 種類ごとの形。決まった予定と一度きりの予定は、時刻が分からないまま確認待ちにできる。 */
export const structuredFor = {
  routine: routine.nullable(),
  commitment: commitment.nullable(),
  preference,
  work_style: z.null(),
  project: z.null(),
};
export const contextKind = z.enum(["routine", "commitment", "preference", "work_style", "project"]);
export const contextBasis = z.enum(["user_said", "inferred"]);

const columns = {
  id: z.uuid(), statement: z.string(), basis: contextBasis, evidence: z.string().nullable(),
  source: z.enum(["mcp", "paste", "share"]), source_label: z.string().nullable(),
  status: z.enum(["pending", "accepted", "rejected"]), expires_at: z.string().nullable(),
  created_at: z.string(),
};
const contextRow = z.discriminatedUnion("kind", [
  z.object({ ...columns, kind: z.literal("routine"), structured: structuredFor.routine }),
  z.object({ ...columns, kind: z.literal("commitment"), structured: structuredFor.commitment }),
  z.object({ ...columns, kind: z.literal("preference"), structured: structuredFor.preference }),
  z.object({ ...columns, kind: z.enum(["work_style", "project"]), structured: z.null() }),
]);
const fields = `select=${[...Object.keys(columns), "kind", "structured"].join(",")}`;

function shown({ source_label: sourceLabel, expires_at: expiresAt, created_at: createdAt, ...item }: z.infer<typeof contextRow>) {
  return { ...item, sourceLabel, expiresAt, createdAt };
}
/** AI・貼り付け・共有から受け取り、本人の返事を待つ、または受理した暮らしと仕事の前提。 */
export type ContextItem = ReturnType<typeof shown>;

export async function listContext(db: Db, now: string, only?: "pending"): Promise<{ pending: ContextItem[]; accepted: ContextItem[] }> {
  const filter = only === "pending" ? "status=eq.pending&kind=in.(routine,commitment,preference)" : "status=in.(pending,accepted)";
  const rows = await db.selectAll("fm_context_items", `${fields}&${filter}`
    + `&or=(expires_at.is.null,expires_at.gt.${encodeURIComponent(`"${now}"`)})&order=created_at.desc,id.asc`, contextRow);
  const items = rows.map(shown);
  return { pending: items.filter(item => item.status === "pending"), accepted: items.filter(item => item.status === "accepted") };
}

const INTERVIEW_LIMIT = 5;
/** 計画への影響が大きい順。 */
const interviewOrder: ContextItem["kind"][] = ["routine", "commitment", "preference", "project", "work_style"];

/** 声の「はい」だけで受理できる候補。時刻の無い予定は画面で選んでもらい、`since` 以降に本人が言ったことは端末が受理する。 */
export async function interviewItems(db: Db, now: string, since?: string | null): Promise<ContextItem[]> {
  const { pending } = await listContext(db, now);
  return pending.filter(item => item.structured !== null || item.kind === "work_style" || item.kind === "project")
    .filter(item => !since || item.basis !== "user_said" || Date.parse(item.createdAt) < Date.parse(since))
    .sort((a, b) => interviewOrder.indexOf(a.kind) - interviewOrder.indexOf(b.kind)).slice(0, INTERVIEW_LIMIT);
}

export async function contextByIds(db: Db, ids: string[]): Promise<ContextItem[]> {
  const rows = await db.select("fm_context_items", `${fields}&id=in.(${ids.join(",")})&status=neq.rejected&order=id.asc`, contextRow);
  return rows.map(shown);
}

/** 受理・却下・取り消し。同じ返事を送り直しても1回分になる。直した内容は種類に合う形だけを受け取る。 */
export async function replyContext(db: Db, id: string, reply: { accept: boolean; structured?: unknown }): Promise<ContextItem> {
  const [item] = await db.select("fm_context_items", `${fields}&id=eq.${id}`, contextRow);
  if (!item) throw new HttpError(404, "context_not_found");
  const edited = structuredFor[item.kind].safeParse(reply.structured ?? item.structured);
  if (!edited.success) throw new HttpError(400, "invalid_input");
  if (reply.accept && edited.data === null && (item.kind === "routine" || item.kind === "commitment")) {
    throw new HttpError(422, "structured_required");
  }
  const saved = await db.rpc("fm_reply_context", {
    p_id: id, p_accept: reply.accept, p_structured: reply.structured === undefined ? null : edited.data,
  }, contextRow.nullable());
  if (!saved) throw new HttpError(404, "context_not_found");
  return shown(saved);
}
