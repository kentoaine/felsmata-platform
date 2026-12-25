import type { Context } from "hono";
import { hasAIConsent } from "./ai-consent";
import type { AppEnv } from "./auth";
import { memoryService } from "./connector-service";
import type { Env } from "./env";
import { withinDeadline } from "./http";
import { scoreMemories, taskEmbeddingText } from "./memory-ranking";
import type { ReserveQueries } from "./query-embeddings";
import { embeddingInput, embed } from "./sarashina";

type Service = NonNullable<ReturnType<typeof memoryService>>;
type Scope = Parameters<Service["claimEmbedding"]>[0];

async function indexRows(env: Env, service: Service, scope: Scope, signal: AbortSignal, limit: number) {
  for (let i = 0; i < limit && !signal.aborted; i++) {
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const job = await service.claimEmbedding(scope, attempt);
    if (!job || !hasAIConsent(job)) return;
    if (job.kind === "task" && job.task_status !== "open") return;
    const body = job.kind === "task" ? taskEmbeddingText(job)
      : job.confirmed_at && !job.superseded_by && !job.superseded_at && (job.context_kind === "way" || job.context_kind === "fact")
        ? job.body : undefined;
    const text = body && embeddingInput(body, job.display_name);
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
    if (!hasAIConsent(job) || job.task_status !== "open") return;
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

export async function indexTaskForDecomposition(env: Env, taskId: string, signal: AbortSignal) {
  const service = memoryService(env);
  if (service && env.SARASHINA_API_KEY?.trim()) await indexRows(env, service, { taskId }, signal, 1);
}

export async function catchUpMemoryIndex(env: Env) {
  const service = memoryService(env);
  if (service && env.SARASHINA_API_KEY?.trim()) await processJobs(env, service, {}, true);
}

export function reserveMcpQueries(env: Env, tokenHash: string): ReserveQueries {
  return (count, signal) => memoryService(env)?.reserveQueries(tokenHash, count, signal) ?? Promise.resolve(null);
}

export async function mcpIntakeMemories(env: Env, tokenHash: string) {
  const service = memoryService(env);
  if (service) return withinDeadline(1000, signal => service.readIntake(tokenHash, signal));
}
