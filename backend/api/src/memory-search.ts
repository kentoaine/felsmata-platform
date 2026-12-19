import { z } from "zod";
import { callMemoryTitles, titleKey, type CallContextInput } from "./call-context";
import { isFactMemory, MEMORY_QUERY_LIMIT, RECENT_LONG_LIMIT, RELATED_FACT_LIMIT } from "./call-memories";
import type { Db } from "./db";
import type { Env } from "./env";
import { sha256Hex } from "./hash";
import { memoryRow } from "./models";
import { hasAIConsent, hasStoredAIConsent } from "./routes/profile";
import { canSendToSarashina, embed, EMBEDDING_MODEL } from "./sarashina";

const DOCUMENT_LIMIT = 8;
const PAGE_SIZE = 64;
const missingFact = z.object({ id: z.uuid(), body: z.string() });
const cacheRow = z.object({ id: z.uuid(), text_hash: z.string() });
const cacheColumns = "id,text_hash";

export async function withinDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const signal = AbortSignal.timeout(ms);
  if (signal.aborted) return;
  const expired = new Promise<undefined>(resolve => {
    signal.addEventListener("abort", () => { resolve(undefined); }, { once: true });
  });
  return Promise.race([work(signal), expired]).catch(() => undefined);
}

async function pendingFacts(db: Db, callId: string, signal: AbortSignal) {
  const candidates: z.infer<typeof missingFact>[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    signal.throwIfAborted();
    const page = await db.rpc("fm_missing_memory_embeddings", {
      p_call_id: callId, p_model: EMBEDDING_MODEL, p_offset: offset, p_limit: PAGE_SIZE,
    }, missingFact.array(), signal);
    for (const item of page) {
      if (canSendToSarashina(item.body)) candidates.push(item);
      if (candidates.length === DOCUMENT_LIMIT) return candidates;
    }
    if (page.length < PAGE_SIZE) return candidates;
  }
}

export async function embedApprovedFacts(db: Db, env: Env, callId: string) {
  if (!env.SARASHINA_API_KEY?.trim()) return;
  await withinDeadline(5000, async signal => {
    if (!(await hasStoredAIConsent(db, signal))) return;
    const facts = await pendingFacts(db, callId, signal);
    for (const { id, body } of facts) {
      const embedding = await embed(env, body, "RETRIEVAL_DOCUMENT", signal);
      if (!embedding) return;
      const hash = await sha256Hex(body);
      signal.throwIfAborted();
      const saved = await db.rpc("fm_save_memory_embedding", {
        p_memory_id: id, p_body_hash: hash, p_model: EMBEDDING_MODEL, p_embedding: embedding,
      }, z.boolean(), signal);
      if (!saved) return;
    }
  });
}

async function queryIds(db: Db, env: Pick<Env, "SARASHINA_API_KEY">, titles: string[], signal: AbortSignal) {
  const queries = await Promise.all(titles.map(async title => ({ title, hash: await sha256Hex(title) })));
  const hashes = queries.map(query => query.hash);
  const filter = `model=eq.${EMBEDDING_MODEL}&text_hash=in.(${hashes.join(",")})`;
  signal.throwIfAborted();
  const used_at = new Date().toISOString();
  const hits = await db.update("fm_query_embeddings", filter, { used_at }, cacheRow, cacheColumns, signal);
  const ids = new Map(hits.map(row => [row.text_hash, row.id]));
  const missing = queries.filter(query => !ids.has(query.hash));
  if (missing.length) {
    const values = await Promise.all(missing.map(async ({ title, hash }) => ({
      text_hash: hash, model: EMBEDDING_MODEL, used_at, embedding: await embed(env, title, "RETRIEVAL_QUERY", signal),
    })));
    if (signal.aborted || values.some(row => !row.embedding)) return;
    const saved = await db.upsert("fm_query_embeddings", "user_id,text_hash,model", values, cacheRow, cacheColumns, signal);
    for (const row of saved) ids.set(row.text_hash, row.id);
  }
  const found = hashes.flatMap(hash => ids.get(hash) ?? []);
  if (found.length === hashes.length) return found;
}

export async function searchCallFacts(db: Db, env: Env, input: CallContextInput) {
  if (!env.SARASHINA_API_KEY?.trim() || !hasAIConsent(input.profile)
    || input.memories.filter(isFactMemory).length <= RECENT_LONG_LIMIT) return;
  const titles = new Set<string>();
  for (const name of callMemoryTitles(input)) {
    const title = titleKey(name);
    if (canSendToSarashina(title)) titles.add(title);
    if (titles.size === MEMORY_QUERY_LIMIT) break;
  }
  if (!titles.size) return;
  return withinDeadline(1000, async signal => {
    const ids = await queryIds(db, env, [...titles], signal);
    if (!ids || signal.aborted) return;
    const matches = await db.rpc("fm_search_call_memories", {
      p_query_ids: ids, p_model: EMBEDDING_MODEL, p_limit: RELATED_FACT_LIMIT,
    }, memoryRow.refine(isFactMemory).array().max(RELATED_FACT_LIMIT), signal);
    signal.throwIfAborted();
    if (matches.length) return matches;
  });
}

/** タスクの題名に近い事実と進め方。同意は呼び出し側で確かめ、引けなければ空を返す。 */
export async function searchTaskMemories(db: Db, env: Pick<Env, "SARASHINA_API_KEY">, title: string, limit: number, signal: AbortSignal) {
  const query = titleKey(title);
  if (!env.SARASHINA_API_KEY?.trim() || !canSendToSarashina(query)) return [];
  const ids = await queryIds(db, env, [query], signal);
  if (!ids || signal.aborted) return [];
  return db.rpc("fm_search_call_memories", {
    p_query_ids: ids, p_model: EMBEDDING_MODEL, p_limit: limit, p_kinds: ["fact", "way"],
  }, memoryRow.array().max(limit), signal);
}
