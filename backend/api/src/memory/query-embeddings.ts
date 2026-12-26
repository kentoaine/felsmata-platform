import { z } from "zod";
import { MEMORY_QUERY_LIMIT } from "../calls/call-memories";
import type { Env } from "../env";
import { sha256Hex } from "../hash";
import { embed, embeddingInput } from "../ai/sarashina";

export type Query = { title: string; hash: string };
export type ReserveQueries = (count: number, signal: AbortSignal) => Promise<{ count: number; display_name: string } | null>;
export const cacheRow = z.object({ text_hash: z.string() });

export function hashQueries(titles: string[]) {
  return Promise.all(titles.map(async title => ({ title, hash: await sha256Hex(title) })));
}

export async function embedMissingQueries(
  env: Pick<Env, "SARASHINA_API_KEY">, queries: Query[], hits: z.infer<typeof cacheRow>[],
  signal: AbortSignal, reserve: ReserveQueries,
) {
  const saved = new Set(hits.map(row => row.text_hash));
  const missing = queries.filter(q => !saved.has(q.hash));
  const values = [];
  for (let start = 0; start < missing.length; start += MEMORY_QUERY_LIMIT) {
    signal.throwIfAborted();
    const size = Math.min(MEMORY_QUERY_LIMIT, missing.length - start);
    const allowance = await reserve(size, signal);
    signal.throwIfAborted();
    if (!allowance?.count) break;
    const { count, display_name } = allowance;
    const batch = await Promise.all(missing.slice(start, start + count).map(async ({ title, hash }) => {
      const text = embeddingInput(title, display_name);
      const embedding = text && await embed(env, text, "RETRIEVAL_QUERY", signal);
      return embedding ? { text_hash: hash, embedding } : undefined;
    }));
    const completed = batch.filter(row => row !== undefined);
    values.push(...completed);
    if (completed.length < size) break;
  }
  signal.throwIfAborted();
  return values;
}
