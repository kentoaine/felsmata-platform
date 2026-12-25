import type { Context } from "hono";
import { hasAIConsent } from "./ai-consent";
import type { AppEnv } from "./auth";
import { memoryService } from "./connector-service";
import type { Db } from "./db";
import type { Env } from "./env";
import { scoreMemories, taskEmbeddingText } from "./memory-ranking";
import { cacheRow, embedMissingQueries, type Query, type ReserveQueries } from "./query-embeddings";
import { embeddingInput, embed, EMBEDDING_MODEL } from "./sarashina";

type Service = NonNullable<ReturnType<typeof memoryService>>;
type Scope = Parameters<Service["claimEmbedding"]>[0];

async function indexRows(env: Env, service: Service, scope: Scope, signal: AbortSignal, limit: number) {
  for (let i = 0; i < limit && !signal.aborted; i++) {
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const job = await service.claimEmbedding(scope, attempt);
    if (!job || !hasAIConsent(job)) return;
    const text = job.kind === "task" ? taskEmbeddingText(job)
      : job.context_kind === "place" || job.context_kind === "time" ? undefined : embeddingInput(job.body, job.display_name);
    if (!text) {
      await service.finishEmbedding(job.ticket, null, attempt);
      continue;
    }
    const embedding = await embed(env, text, job.kind === "memory" ? "RETRIEVAL_DOCUMENT" : "RETRIEVAL_QUERY", attempt);
    if (!embedding || attempt.aborted) return;
    await service.finishEmbedding(job.ticket, embedding, attempt);
  }
}

async function rankRows(env: Env, service: Service, scope: Scope, signal: AbortSignal, limit: number) {
  if (!env.OPENAI_API_KEY.trim() || !env.OPENAI_MODEL.trim()) return;
  for (let i = 0; i < limit && !signal.aborted; i++) {
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const job = await service.claimRank(scope, attempt);
    if (!job) return;
    if ("unchanged" in job) continue;
    if (!hasAIConsent(job)) return;
    const scores = await scoreMemories(env, job, job.candidates, attempt);
    await service.finishRank(job.ticket, scores, attempt);
  }
}

async function processJobs(env: Env, service: Service, scope: Scope, scheduled: boolean) {
  const signal = AbortSignal.timeout(scheduled ? 120_000 : 25_000);
  await indexRows(env, service, scope, signal, scheduled ? 60 : 10).catch(() => undefined);
  await rankRows(env, service, scope, signal, scheduled ? 30 : 2).catch(() => undefined);
}

export function indexAfterSave(c: Context<AppEnv>, mcpTaskId?: string) {
  const service = memoryService(c.env);
  if (!service || !c.env.SARASHINA_API_KEY?.trim()) return;
  const scope = mcpTaskId ? { taskId: mcpTaskId } : { userId: c.var.user.userId };
  c.executionCtx.waitUntil(processJobs(c.env, service, scope, false));
}

export async function catchUpMemoryIndex(env: Env) {
  const service = memoryService(env);
  if (service && env.SARASHINA_API_KEY?.trim()) await processJobs(env, service, {}, true);
}

export function reserveMcpQueries(env: Env, tokenHash: string): ReserveQueries {
  return (count, signal) => memoryService(env)?.reserveQueries({ tokenHash }, count, signal) ?? Promise.resolve(0);
}

async function cacheEventQueries(db: Db, env: Env, userId: string, service: Service, queries: Query[]) {
  const signal = AbortSignal.timeout(8000);
  const filter = `model=eq.${EMBEDDING_MODEL}&text_hash=in.(${queries.map(q => q.hash).join(",")})`;
  const used_at = new Date().toISOString();
  const hits = await db.update("fm_query_embeddings", filter, { used_at }, cacheRow, "text_hash", signal);
  const rows = await embedMissingQueries(env, queries, hits, signal,
    (count, attempt) => service.reserveQueries({ userId }, count, attempt));
  const values = rows.map(({ text_hash, embedding }) => ({
    text_hash, model: EMBEDDING_MODEL, used_at, embedding: JSON.stringify(embedding),
  }));
  if (values.length && !signal.aborted) {
    await db.upsert("fm_query_embeddings", "user_id,text_hash,model", values, cacheRow, "text_hash", signal);
  }
}

export function warmEventQueries(c: Context<AppEnv>, queries: Query[]) {
  const service = memoryService(c.env);
  if (!queries.length || !service || !c.env.SARASHINA_API_KEY?.trim()) return;
  c.executionCtx.waitUntil(cacheEventQueries(c.var.db, c.env, c.var.user.userId, service, queries).catch(() => undefined));
}
