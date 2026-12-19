import type { Context } from "hono";
import { hasAIConsent } from "./ai-consent";
import type { AppEnv } from "./auth";
import { callMemorySources, titleKey, type CallContextInput } from "./call-context";
import { MEMORY_QUERY_LIMIT, RELATED_MEMORY_LIMIT } from "./call-memories";
import type { Db } from "./db";
import { sha256Hex } from "./hash";
import { warmEventQueries } from "./memory-background";
import { taskEmbeddingText } from "./memory-ranking";
import { memoryRow, type MemoryRow } from "./models";
import { canSendToSarashina, EMBEDDING_MODEL } from "./sarashina";

const matches = memoryRow.refine(item => item.kind === "long").array().max(RELATED_MEMORY_LIMIT);

/** 本人の Db でタスクの関連記憶を引く。未計算分の類似順・新着順への切り替えは同じ RPC 内で行う。 */
export async function relatedTaskMemories(
  db: Db, taskIds: readonly string[], options: { limit?: number; queryHashes?: string[] } = {},
): Promise<MemoryRow[]> {
  const ids = [...new Set(taskIds)].slice(0, MEMORY_QUERY_LIMIT);
  const hashes = options.queryHashes?.slice(0, MEMORY_QUERY_LIMIT) ?? [];
  if (!ids.length && !hashes.length) return [];
  const limit = Math.min(options.limit ?? RELATED_MEMORY_LIMIT, RELATED_MEMORY_LIMIT);
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const signal = AbortSignal.timeout(500);
  const expired = new Promise<MemoryRow[]>(resolve => {
    signal.addEventListener("abort", () => { resolve([]); }, { once: true });
  });
  const rows = await Promise.race([db.rpc("fm_related_task_memories", {
    p_task_ids: ids, p_query_hashes: hashes, p_model: EMBEDDING_MODEL, p_limit: limit,
  }, matches, signal), expired]).catch(() => []);
  return signal.aborted ? [] : rows.filter(item => canSendToSarashina(item.body)).slice(0, limit);
}

export async function searchCallMemories(c: Context<AppEnv>, input: CallContextInput) {
  if (!hasAIConsent(input.profile)) return [];
  const { tasks, eventTitles } = callMemorySources(input);
  const ids: string[] = [];
  for (const task of tasks) {
    if (taskEmbeddingText(task)) ids.push(task.id);
    if (ids.length === MEMORY_QUERY_LIMIT) break;
  }
  const titles = [...new Set(eventTitles.map(titleKey).filter(canSendToSarashina))].slice(0, MEMORY_QUERY_LIMIT);
  const queries = await Promise.all(titles.map(async title => ({ title, hash: await sha256Hex(title) })));
  warmEventQueries(c, queries);
  return relatedTaskMemories(c.var.db, ids, { queryHashes: queries.map(query => query.hash) });
}
