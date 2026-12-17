import { suitableMemory } from "./life-context";
import type { MemoryRow } from "./models";

export const RECENT_LONG_LIMIT = 40;
export const RELATED_FACT_LIMIT = 16;
export const MEMORY_QUERY_LIMIT = 8;
const ADDITIONAL_RECENT_LIMIT = 8;
export const SUMMARY_LIMIT = 3;
export const LOCAL_LIMIT = 12;
const SHORT_LIMIT = 8;
const LOCAL_BODY_LENGTH = 300;

function memoryKey(text: string): string {
  const prefix = Array.from(text).slice(0, LOCAL_BODY_LENGTH).join("");
  return prefix.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function uniqueLocalMemories(memories: MemoryRow[], localMemories: string[]): string[] {
  const seen = new Set(memories.map((item) => memoryKey(item.body)));
  return localMemories.filter((item) => {
    const key = memoryKey(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isFactKind(kind: MemoryRow["context_kind"]) {
  return kind == null || kind === "fact";
}

export function isFactMemory(item: MemoryRow) {
  return item.kind === "long" && isFactKind(item.context_kind);
}

function selectFacts(newest: MemoryRow[], related?: MemoryRow[]) {
  if (!related?.length) return newest.slice(0, RECENT_LONG_LIMIT);
  const matched = related.slice(0, RELATED_FACT_LIMIT);
  const ids = new Set(matched.map(item => item.id));
  return [...matched, ...newest.filter(item => !ids.has(item.id)).slice(0, ADDITIONAL_RECENT_LIMIT)];
}

export function selectCallMemories(input: {
  memories: MemoryRow[]; relatedFacts?: MemoryRow[]; recentSummaries: string[]; localMemories: string[];
}) {
  const preferences: Record<"place" | "time" | "way", MemoryRow[]> = { place: [], time: [], way: [] };
  const facts: MemoryRow[] = [];
  const recent: MemoryRow[] = [];
  for (const item of input.memories) {
    if (!suitableMemory(item.body)) continue;
    if (item.kind === "short") recent.push(item);
    else if (isFactKind(item.context_kind)) facts.push(item);
    else preferences[item.context_kind].push(item);
  }
  const newest = (a: MemoryRow, b: MemoryRow) => Date.parse(b.created_at) - Date.parse(a.created_at);
  const long = selectFacts(facts.sort(newest), input.relatedFacts?.filter(item => suitableMemory(item.body)));
  const short = recent.sort(newest).slice(0, SHORT_LIMIT);
  const { place, time, way } = preferences;
  const local = uniqueLocalMemories([...place, ...time, ...way, ...long, ...short], input.localMemories.filter(suitableMemory));
  const section = (title: string, rows: MemoryRow[]) => rows.length ? [`【${title}】`, ...rows.map(item => `・${item.body}`)] : [];
  const lines = [
    ...input.recentSummaries.filter(suitableMemory).slice(0, SUMMARY_LIMIT).map((summary) => `前回までの通話: ${summary}`),
    ...section("場所", place),
    ...section("時間帯", time),
    ...section("進め方", way),
    ...long.map((item) => `覚えていること: ${item.body}`),
    ...short.map((item) => `最近のこと: ${item.body}`),
    ...local.slice(0, LOCAL_LIMIT).map((item) => `本人の端末の記録: ${item}`),
  ];
  return { text: lines.join("\n") || "まだ記録はない", hasPlaceOrTime: place.length > 0 || time.length > 0 };
}
