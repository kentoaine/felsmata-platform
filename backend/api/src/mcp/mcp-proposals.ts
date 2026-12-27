import { z } from "zod";
import { hasAIConsent, MCP_PROPOSAL_EMBEDDING_VERSIONS } from "../ai/ai-consent";
import { sha256Hex } from "../hash";
import { withinDeadline } from "../http";
import { externalField, materialUrl, taskContent } from "./mcp-content";
import type { McpContext } from "./agent-tools";
import { profileRow, taskOrigin } from "../models";
import { cacheRow, embedMissingQueries, hashQueries } from "../memory/query-embeddings";
import { EMBEDDING_MODEL } from "../ai/sarashina";
import { titleKey } from "../tasks/task-actions";

const candidate = z.strictObject({
  title: externalField(120).refine(taskContent).describe("本人がやることになった用件"),
  due_at: z.iso.datetime({ offset: true }).optional().describe("明示された締切だけ。ISO 8601、オフセット付き"),
  origin: z.strictObject({
    kind: taskOrigin.shape.kind,
    label: externalField(80).refine(taskContent).describe("出どころの表示名。例「メール: 研究室の連絡」"),
    excerpt: externalField(300).optional().describe("本人が担当する根拠に限った短い抜粋"),
    url: materialUrl.optional().describe("元の資料への https リンク"),
  }),
  reference: externalField(200).optional().describe("同じ用件に使い続ける不透明な参照。本文や個人情報を含めない"),
});

export const proposalInput = z.strictObject({
  candidates: candidate.array().min(1).max(10),
});
export const proposalBatch = proposalInput.extend({ candidates: z.unknown().array().min(1).max(10) });
const outcome = z.discriminatedUnion("status", [
  z.object({ status: z.literal("created"), id: z.uuid() }),
  z.object({ status: z.literal("duplicate"), id: z.uuid() }),
  z.object({ status: z.literal("limit") }),
  z.object({ status: z.literal("invalid") }),
]);

async function cleanCandidate(value: unknown) {
  const parsed = candidate.safeParse(value);
  if (!parsed.success) return null;
  const { origin, reference, ...task } = parsed.data;
  return {
    ...task,
    origin: { ...origin, excerpt: origin.excerpt && taskContent(origin.excerpt) ? origin.excerpt : undefined },
    reference_hash: reference && await sha256Hex(reference),
  };
}

const contextRow = profileRow.pick({ ai_consent_version: true, ai_consent_at: true }).extend({
  titles: z.string().array(), cached: cacheRow.array(),
});

export async function proposalQueries({ db, tokenHash, env, reserveQueries }: McpContext, inputs: string[]) {
  if (!env.SARASHINA_API_KEY?.trim()) return;
  const titles = new Set(inputs.map(titleKey).filter(taskContent));
  if (!titles.size) return;
  return withinDeadline(5000, async signal => {
    const context = await db.rpc("fm_mcp_proposal_context", {
      p_token_hash: tokenHash, p_model: EMBEDDING_MODEL, p_titles: [...titles].slice(0, 12),
    }, contextRow.nullable(), signal);
    if (!context || !hasAIConsent(context)) return;
    for (const text of context.titles) {
      const title = titleKey(text);
      if (taskContent(title)) titles.add(title);
    }
    const queries = await hashQueries([...titles].slice(0, 128));
    const authorized = MCP_PROPOSAL_EMBEDDING_VERSIONS.includes(context.ai_consent_version ?? "");
    const values = authorized ? await embedMissingQueries(env, queries, context.cached, signal, reserveQueries) : [];
    return { model: EMBEDDING_MODEL, hashes: queries.map(q => q.hash), values };
  });
}

export async function proposeTasks(context: McpContext, { candidates }: z.infer<typeof proposalBatch>) {
  const cleaned = await Promise.all(candidates.map(cleanCandidate));
  const titles = cleaned.flatMap(item => item ? [item.title] : []);
  if (!titles.length) return { results: cleaned.map(() => ({ status: "invalid" })) };
  const queries = await proposalQueries(context, titles);
  const results = await context.db.rpc("fm_mcp_propose_tasks", {
    p_token_hash: context.tokenHash, p_candidates: cleaned, p_queries: queries ?? null,
  }, outcome.array().length(candidates.length));
  return { results };
}
