import { z } from "zod";
import { MEMORY_QUERY_LIMIT } from "./call-memories";
import type { Env } from "./env";
import { sha256Hex } from "./hash";
import { embed, EMBEDDING_MODEL } from "./sarashina";

export const cacheRow = z.object({ id: z.uuid(), text_hash: z.string() });

export async function withinDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const signal = AbortSignal.timeout(ms);
  if (signal.aborted) return;
  const expired = new Promise<undefined>(resolve => {
    signal.addEventListener("abort", () => { resolve(undefined); }, { once: true });
  });
  return Promise.race([work(signal), expired]).catch(() => undefined);
}

/** 通話検索とタスク照合で同じモデル・本文ハッシュを使う。キャッシュの読み書きには各入口の認可を使う。 */
export async function prepareQueries(
  env: Pick<Env, "SARASHINA_API_KEY">, titles: string[], signal: AbortSignal,
  lookup: (hashes: string[], usedAt: string) => Promise<z.infer<typeof cacheRow>[]>,
) {
  const queries = await Promise.all(titles.map(async title => ({ title, hash: await sha256Hex(title) })));
  const hashes = queries.map(query => query.hash);
  signal.throwIfAborted();
  const used_at = new Date().toISOString();
  const hits = await lookup(hashes, used_at);
  const ids = new Map(hits.map(row => [row.text_hash, row.id]));
  const missing = queries.filter(query => !ids.has(query.hash));
  const values = [];
  for (let start = 0; start < missing.length; start += MEMORY_QUERY_LIMIT) {
    signal.throwIfAborted();
    const batch = await Promise.all(missing.slice(start, start + MEMORY_QUERY_LIMIT).map(async ({ title, hash }) => ({
      text_hash: hash, model: EMBEDDING_MODEL, used_at, embedding: await embed(env, title, "RETRIEVAL_QUERY", signal),
    })));
    values.push(...batch.filter(row => row.embedding));
    if (batch.some(row => !row.embedding)) break;
  }
  signal.throwIfAborted();
  return { hashes, ids, values };
}
