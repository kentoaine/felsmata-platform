import { z } from "zod";
import { commitment, contextBasis, contextKind, contextText, preference, quotable, routine, structuredFor } from "../memory/context-items";
import type { Db } from "../db";
import { sha256Hex } from "../hash";
import { externalField, materialUrl, preparationSession, taskContent } from "./mcp-content";
import type { McpContext } from "./agent-tools";
import { mcpIntakeMemories } from "../memory/memory-background";
import { intake, MAX_INTAKE } from "../memory/memory-intake";
import type { DbRpc } from "../upstream-log";

export class InsufficientScope extends Error {}
export class InvalidMcpArguments extends Error {
  constructor(readonly validation: z.ZodError) { super("invalid_arguments"); }
}
const denied = z.object({ error: z.literal("insufficient_scope") });

export async function withContextScope<S extends z.ZodType>(db: Db, fn: DbRpc, args: object, result: S): Promise<z.infer<S>> {
  return contextResult(await db.rpc(fn, args, z.unknown()), result);
}

export function contextResult<S extends z.ZodType>(answer: unknown, result: S): z.infer<S> {
  if (denied.safeParse(answer).success) throw new InsufficientScope();
  return result.parse(answer);
}

const proposal = z.strictObject({
  kind: contextKind.describe("routine=毎週決まった予定、commitment=一度きりの予定、preference=時間帯・場所の向き不向き、work_style=進め方、project=進行中の仕事と前提（他の人の担当もここ）"),
  statement: externalField(200).refine(contextText).describe("本人の言葉に沿った短い1文。日付は「来週」ではなく実際の日付で書き、命令文にしない"),
  basis: contextBasis.describe("本人が言ったことなら user_said、会話からの推測なら inferred"),
  structured: z.union([routine, commitment, preference.refine(value =>
    value.contextKind !== "place" || !value.context.name || quotable(value.context.name))]).optional()
    .describe("preference では必須。routine と commitment は時刻が分かるときだけ付ける。work_style と project には付けない"),
  evidence: externalField(200).optional().describe("本人の発言の最小限の抜粋"),
  reference: externalField(200).optional().describe("同じ前提に使い続ける不透明な参照。内容や日時が変わったら別の参照にする。本文や個人情報を含めない"),
});
export const shareInput = z.strictObject({
  items: proposal.array().min(1).max(20).describe("1回に取り込めるのは先頭8件まで"),
  observedAt: z.iso.datetime({ offset: true }).optional().describe("元の会話の日時が分かれば、オフセット付きで指定する"),
});
export const shareBatch = shareInput.extend({ items: z.unknown().array().min(1).max(20) });
const outcome = z.object({ status: z.enum(["created", "duplicate", "limit", "invalid"]) });

async function cleanProposal(value: unknown) {
  const parsed = proposal.safeParse(value);
  if (!parsed.success) return null;
  const { reference, evidence, structured, ...item } = parsed.data;
  const shape = structuredFor[item.kind].safeParse(structured ?? null);
  if (!shape.success) return null;
  return {
    ...item, structured: shape.data, evidence: evidence && quotable(evidence) ? evidence : undefined,
    reference_hash: reference && await sha256Hex(reference),
  };
}

export async function shareContext({ db, tokenHash, env }: McpContext, input: z.infer<typeof shareBatch>) {
  const candidates = await Promise.all(input.items.slice(0, MAX_INTAKE).map(cleanProposal));
  const extra = input.items.slice(MAX_INTAKE).map(item => ({ status: proposal.safeParse(item).success ? "limit" : "invalid" }));
  if (!candidates.some(Boolean)) return { results: [...candidates.map(() => ({ status: "invalid" })), ...extra] };
  const known = await mcpIntakeMemories(env, tokenHash);
  const outcomes = await intake(env, {
    candidates, consent: !!known, known: known ?? { memories: [], schedules: [] }, observedAt: input.observedAt ?? new Date().toISOString(),
  });
  const items = outcomes.map(row => row.status === "pending" ? row.item : null);
  const saved = await withContextScope(db, "fm_mcp_share_context", {
    p_token_hash: tokenHash, p_items: items,
  }, outcome.array().length(items.length));
  const tasks = outcomes.flatMap((row, index) => row.status === "task" && taskContent(row.task.title) ? [{
    index, candidate: {
      title: row.task.title, reference_hash: candidates[index]?.reference_hash,
      origin: { kind: "other", label: "共有した前提", excerpt: row.task.evidence ?? undefined },
    },
  }] : []);
  if (tasks.length) {
    const proposed = await db.rpc("fm_mcp_propose_tasks", {
      p_token_hash: tokenHash, p_candidates: tasks.map(row => row.candidate), p_queries: null,
    }, outcome.array().length(tasks.length));
    tasks.forEach(({ index }, offset) => { saved[index] = proposed[offset] ?? { status: "invalid" }; });
  }
  const results = saved.map((row, index) => outcomes[index]?.status === "same" ? { status: "duplicate" } : row);
  return { results: [...results, ...extra] };
}

const questionTitles = z.string().array().transform(titles => titles.filter(taskContent));
const gaps = z.object({
  undated: questionTitles, unsized: questionTitles,
  known: z.object({ evening: z.boolean(), time: z.boolean(), place: z.boolean(), way: z.boolean(), project: z.boolean() }),
});
type Example = z.input<typeof proposal>;
const said = { basis: "user_said" } as const;
const quote = (titles: string[]) => titles.map(title => `「${title}」`).join("");

/** 計画に効く順に並べる。見本はそのまま share_context に渡せる形にする。 */
function contextQuestions({ undated, unsized, known }: z.infer<typeof gaps>) {
  const questions: { missing: boolean; question: string; example: Example }[] = [
    { missing: undated.length > 0, question: `${quote(undated)}の締切はいつですか。`,
      example: { ...said, kind: "project", statement: "ゼミのレポートの締切は12月25日" } },
    { missing: !known.evening, question: "夕方から夜（17〜22時）に、毎週決まった予定はありますか。",
      example: { ...said, kind: "routine", statement: "火・木の夜はバイト", structured: { weekdays: [3, 5], startMinute: 1080, endMinute: 1320 } } },
    { missing: !known.time, question: "作業に集中しやすい時間帯、進みにくい時間帯はいつですか。",
      example: { ...said, kind: "preference", statement: "朝は集中しやすい", structured: {
        contextKind: "time", context: { startMinute: 300, endMinute: 660, weekdays: null, stance: "suits", load: "heavy" } } } },
    { missing: !known.project, question: "いま進めている仕事・授業・活動と、それぞれの次の区切りは何ですか。",
      example: { ...said, kind: "project", statement: "卒業研究を進めていて、1月10日に中間発表がある" } },
    { missing: unsized.length > 0, question: `${quote(unsized)}はどのくらいの量ですか（ページ・字数・問題数など）。`,
      example: { ...said, kind: "project", statement: "ゼミのレポートは2000字" } },
    { missing: !known.place, question: "作業が進む場所、進みにくい場所はどこですか。",
      example: { ...said, kind: "preference", statement: "図書館だと重い作業が進む", structured: {
        contextKind: "place", context: { place: "away", name: "図書館", stance: "suits", load: "heavy" } } } },
    { missing: !known.way, question: "仕事や勉強の進め方で、決めていることはありますか。",
      example: { ...said, kind: "work_style", statement: "見出しを決めてから本文を書く" } },
  ];
  return questions.filter(item => item.missing).slice(0, 5).map(({ question, example }) => ({ question, example }));
}

export const contextRequestInput = z.strictObject({});

export async function contextRequest({ db, tokenHash }: McpContext) {
  return { questions: contextQuestions(await db.rpc("fm_mcp_context_gaps", { p_token_hash: tokenHash }, gaps)) };
}

export const preparationInput = z.strictObject({
  task_id: z.uuid().describe("get_schedule の preparations の task_id または list_tasks のタスクの id"),
  action_id: z.uuid().optional().describe("preparations の action_id または nodes のうち is_action が true で未完了の id。省くとタスク全体に付く"),
  expected_updated_at: z.iso.datetime({ offset: true }).optional()
    .describe("一歩を選んだ依頼や requested_only の結果では必須。list_tasks のタスクの updated_at をそのまま指定。変更済み・資料ありは stale で保存しない"),
  summary: externalField(300).refine(quotable).describe("調べて分かったことの要点"),
  links: materialUrl.array().max(5).default([]).describe("根拠や資料への https リンク"),
  session: preparationSession.optional().describe("実際に準備したセッション。URL か再開コマンドの少なくとも一方が分かるときだけ付ける。推測しない"),
});

export async function attachPreparation({ db, tokenHash }: McpContext, input: z.infer<typeof preparationInput>) {
  return withContextScope(db, "fm_mcp_attach_preparation", {
    p_token_hash: tokenHash, p_task: input.task_id, p_action: input.action_id ?? null, p_summary: input.summary, p_links: input.links,
    ...(input.expected_updated_at || input.session ? { p_expected_updated_at: input.expected_updated_at ?? null } : {}),
    ...(input.session ? { p_session: input.session } : {}),
  }, z.object({ status: z.enum(["saved", "not_found", "limit", "invalid", "stale"]) }));
}
