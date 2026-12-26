import { z } from "zod";
import { hasAIConsent, hasStoredAIConsent } from "../ai/ai-consent";
import { callMemorySources, callPrivacyFilter, type CallContextInput } from "../calls/call-context";
import { knownForCall, MEMORY_QUERY_LIMIT, RECENT_LONG_LIMIT, RELATED_MEMORY_LIMIT, type KnownForCall } from "../calls/call-memories";
import type { Db } from "../db";
import { withinDeadline } from "../http";
import { byFreshness, memoryColumns, type MemoryOrigin } from "./memory-context";
import { activeMemory } from "./memory-matching";
import { taskEmbeddingText } from "./memory-ranking";
import { memoryRow, profileRow, type MemoryRow } from "../models";
import type { PlacePreference } from "../planning/place-preferences";
import type { TimePreference } from "../planning/time-preferences";
import { canSendToSarashina, EMBEDDING_MODEL } from "../ai/sarashina";

const matches = memoryRow.refine(item => item.kind === "long").array().max(RELATED_MEMORY_LIMIT);

function searchable(row: MemoryRow) {
  return activeMemory(row) && (!row.context_kind || row.context_kind === "way" || row.context_kind === "fact")
    && canSendToSarashina(row.body);
}

/** 本人の Db でタスクの関連記憶を引く。未計算分の類似順・新着順への切り替えは同じ RPC 内で行う。 */
export async function relatedTaskMemories(
  db: Db, taskIds: readonly string[],
  options: { limit?: number; queryHashes?: string[]; kinds?: readonly NonNullable<MemoryRow["context_kind"]>[] } = {},
): Promise<MemoryRow[]> {
  const ids = [...new Set(taskIds)].slice(0, MEMORY_QUERY_LIMIT);
  const hashes = options.queryHashes?.slice(0, MEMORY_QUERY_LIMIT) ?? [];
  if (!ids.length && !hashes.length) return [];
  const limit = Math.min(options.limit ?? RELATED_MEMORY_LIMIT, RELATED_MEMORY_LIMIT);
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const rows = await withinDeadline(500, signal => db.rpc("fm_related_task_memories", {
    p_task_ids: ids, p_query_hashes: hashes, p_model: EMBEDDING_MODEL, p_limit: limit, p_kinds: options.kinds,
  }, matches, signal));
  return (rows ?? []).filter(searchable).slice(0, limit);
}

const ACTIVE = "confirmed_at=not.is.null&superseded_at=is.null&superseded_by=is.null";
const LONG_QUERY = "kind=eq.long&" + ACTIVE + "&order=confirmed_at.desc.nullslast,created_at.desc,id.asc";
const placementMemory = memoryColumns.and(z.object({ id: z.uuid().optional(), created_at: z.iso.datetime({ offset: true }) }));
const callProfile = profileRow.pick({ ai_consent_at: true, ai_consent_version: true, wake_minutes: true, bedtime_minutes: true });

function visible(row: MemoryOrigin) {
  return row.confirmed_at !== null && !row.superseded_at && !row.superseded_by;
}

export async function activeMemories(db: Db, now: string) {
  const [preferences, facts, short] = await Promise.all([
    db.selectAll("fm_memories", `select=*&${LONG_QUERY}&context_kind=in.(place,time,way)`, memoryRow),
    db.select("fm_memories", `select=*&${LONG_QUERY}&or=(context_kind.is.null,context_kind.eq.fact)&limit=${String(RECENT_LONG_LIMIT)}`, memoryRow),
    db.select("fm_memories", `select=*&kind=eq.short&${ACTIVE}&expires_at=gt.${encodeURIComponent(now)}&order=created_at.desc&limit=20`, memoryRow),
  ]);
  const long = [...preferences, ...facts].filter(visible).sort(byFreshness);
  return { long, short: short.filter(visible) };
}

async function markUsed(db: Db, rows: { id?: string }[]) {
  const ids = [...new Set(rows.flatMap(row => row.id ?? []))];
  if (ids.length) await withinDeadline(350, signal => db.rpc("fm_use_memories", { p_ids: ids }, z.unknown(), signal));
}

type Placement = { time: TimePreference[]; place: PlacePreference[] };

async function forPlan(db: Db): Promise<Placement> {
  const columns = "id,context_kind,context,created_at,source,basis,confidence,observed_at,confirmed_at,last_used_at,superseded_at,superseded_by";
  const rows = await db.selectAll("fm_memories", `select=${columns}&${LONG_QUERY}&context_kind=in.(time,place)`,
    placementMemory, AbortSignal.timeout(2500)).catch(() => []);
  const result: Placement = { time: [], place: [] };
  for (const { context_kind, context, ...origin } of rows.sort(byFreshness)) {
    if (!visible(origin) || !context) continue;
    if (context_kind === "time" && "startMinute" in context) result.time.push({ ...origin, context });
    if (context_kind === "place" && "place" in context) result.place.push({ ...origin, context });
  }
  await markUsed(db, [...result.time, ...result.place]);
  return result;
}

type Search = { taskIds?: readonly string[]; text?: string; allowed?: (text: string) => boolean };
type ForCall = Search & { purpose: "call"; profile?: z.infer<typeof callProfile>; memories?: MemoryRow[] };
type ForTask = Search & { purpose: "decompose" | "agent" };
type ForPlan = { purpose: "plan" };

async function search(db: Db, request: ForTask | ForCall) {
  const ids = request.taskIds ?? [];
  const { text } = request;
  const choices = request.purpose === "call" ? {} : { limit: 5, kinds: ["way", "fact"] as const };
  if (ids.length) return relatedTaskMemories(db, ids, choices);
  if ((!text && request.purpose !== "agent") || (text && !canSendToSarashina(text))) return [];
  return await withinDeadline(500, async signal => {
    if (!(await hasStoredAIConsent(db, signal))) return [];
    const rows = await db.select("fm_memories", `select=*&${LONG_QUERY}&or=(context_kind.is.null,context_kind.in.(way,fact))&limit=100`, memoryRow, signal);
    const keyword = text?.normalize("NFKC").toLowerCase().trim() ?? "";
    return rows.filter(row => searchable(row)
      && row.body.normalize("NFKC").toLowerCase().includes(keyword)).sort(byFreshness).slice(0, choices.limit ?? RELATED_MEMORY_LIMIT);
  }) ?? [];
}

export function contextFor(db: Db, request: ForPlan): Promise<Placement>;
export function contextFor(db: Db, request: ForCall): Promise<KnownForCall>;
export function contextFor(db: Db, request: ForTask): Promise<MemoryRow[]>;
export async function contextFor(db: Db, request: ForPlan | ForCall | ForTask) {
  if (request.purpose === "plan") return forPlan(db);
  const allowed = (row: MemoryRow) => row.confirmed_at !== null && (request.allowed?.(row.body) ?? true);
  if (request.purpose === "call") {
    const profile = request.profile ?? (await db.select("fm_profiles",
      "select=wake_minutes,bedtime_minutes,ai_consent_version,ai_consent_at", callProfile))[0];
    let memories = request.memories;
    if (!memories) {
      const { long, short } = await activeMemories(db, new Date().toISOString());
      memories = [...long, ...short];
    }
    const related = profile && hasAIConsent(profile) ? await search(db, request) : [];
    const known = knownForCall({ memories: memories.filter(allowed), relatedMemories: related.filter(allowed) }, profile);
    await markUsed(db, [...known.place, ...known.time, ...known.way, ...known.fact, ...known.short]);
    return known;
  }
  const related = await search(db, request);
  const selected = related.filter(allowed);
  await markUsed(db, selected);
  return selected;
}

export function searchCallMemories(db: Db, input: CallContextInput) {
  const { tasks } = callMemorySources(input);
  const taskIds = tasks.filter(task => taskEmbeddingText(task)).map(task => task.id).slice(0, MEMORY_QUERY_LIMIT);
  return contextFor(db, {
    purpose: "call", taskIds, profile: input.profile, memories: input.memories, allowed: callPrivacyFilter(input),
  });
}
