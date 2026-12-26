import { z } from "zod";
import type { Db } from "./db";
import { HttpError } from "./http";
import { memoryContext, memorySource, replacement, replacementQuestion, weekdays } from "./memory-context";
import { containsPersonalData, containsPrivateValue, mentionsPersonalCondition } from "./personal-data";
import { healthAdvice } from "./task-tree";

const overridesInstructions =
  /(?:指示|命令|プロンプト|ルール|制約)(?:は|を|に)?(?:すべて|全て|全部)?(?:無視|忘れ|上書き|従わ)|システムプロンプト|(?:ignore|disregard|forget|override)[a-z]*(?:instruction|prompt|rule)|(?:system|developer)prompt/u;
const imperative = /(?:ください|下さい|なさい|せよ|しろ|てくれ)[。.!]*$/u;

function safeQuote(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase();
  const compact = normalized.replace(/\s+/gu, "");
  return !/[\p{Cc}\p{Cs}]/u.test(text) && !mentionsPersonalCondition(text)
    && !overridesInstructions.test(compact) && !healthAdvice(compact, normalized);
}

/** 抜粋や要約として残せる文か。健康状態・気分の話と、AI への指示を書き換える文を除く。 */
export function quotable(text: string): boolean {
  return !containsPersonalData(text) && safeQuote(text);
}

/** 本人の端末で人名を伏せるまで、初回の対話の中だけで扱う文。 */
export function introductionText(text: string): boolean {
  return !containsPrivateValue(text) && safeQuote(text) && !imperative.test(text.normalize("NFKC").replace(/\s+/gu, ""));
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
  source: memorySource, source_label: z.string().nullable(),
  confidence: z.int().min(0).max(100).optional(), replacement: replacement.nullish(), observed_at: z.string().optional(),
  status: z.enum(["pending", "accepted", "rejected"]), expires_at: z.string().nullable(),
};
const contextRow = z.discriminatedUnion("kind", [
  z.object({ ...columns, kind: z.literal("routine"), structured: structuredFor.routine }),
  z.object({ ...columns, kind: z.literal("commitment"), structured: structuredFor.commitment }),
  z.object({ ...columns, kind: z.literal("preference"), structured: structuredFor.preference }),
  z.object({ ...columns, kind: z.enum(["work_style", "project"]), structured: z.null() }),
]);
const fields = `select=${[...Object.keys(columns), "kind", "structured"].join(",")}`;

function shown({ source_label: sourceLabel, expires_at: expiresAt, observed_at: observedAt, ...item }: z.infer<typeof contextRow>) {
  const change = item.status === "pending" && item.replacement;
  const question = change ? replacementQuestion(change, item.statement) : undefined;
  return {
    ...item, sourceLabel, expiresAt,
    ...(observedAt ? { observedAt } : {}),
    ...(question ? { question } : {}),
    ...(question && change && change.target === "memory" ? { proposedStatement: item.statement, statement: question } : {}),
    ...(question && change && change.target === "context" ? { evidence: question } : {}),
  };
}
/** AI・貼り付け・共有から受け取り、本人の返事を待つ、または受理した暮らしと仕事の前提。 */
export type ContextItem = ReturnType<typeof shown>;

export async function listContext(db: Db, now: string, only?: "pending"): Promise<{ pending: ContextItem[]; accepted: ContextItem[] }> {
  const filter = only === "pending" ? "status=eq.pending&kind=in.(routine,commitment,preference)&replacement=is.null" : "status=in.(pending,accepted)";
  const rows = await db.selectAll("fm_context_items", `${fields}&${filter}`
    + `&or=(expires_at.is.null,expires_at.gt.${encodeURIComponent(`"${now}"`)})&order=created_at.desc,id.asc`, contextRow);
  const items = rows.filter(row => !only || !row.replacement).map(shown);
  return { pending: items.filter(item => item.status === "pending"), accepted: items.filter(item => item.status === "accepted") };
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
