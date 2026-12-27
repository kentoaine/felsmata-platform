import { byFreshness } from "../memory/memory-context";
import type { MemoryRow, ProfileRow } from "../models";
import { clockTime } from "../planning/question-text";
import { canSendToSarashina } from "../ai/sarashina";

export const RECENT_LONG_LIMIT = 40;
export const RELATED_MEMORY_LIMIT = 16;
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

function isFactMemory(item: MemoryRow) {
  return item.kind === "long" && isFactKind(item.context_kind);
}

function selectFacts(newest: MemoryRow[], related?: MemoryRow[]) {
  if (!related?.length) return newest.slice(0, RECENT_LONG_LIMIT);
  const matched = related.slice(0, RELATED_MEMORY_LIMIT);
  const ids = new Set(matched.map(item => item.id));
  return [...matched, ...newest.filter(item => !ids.has(item.id)).slice(0, ADDITIONAL_RECENT_LIMIT)];
}

type Selection = { memories: MemoryRow[]; relatedMemories?: MemoryRow[] };

export function knownForCall(input: Selection, profile?: Pick<ProfileRow, "wake_minutes" | "bedtime_minutes">) {
  const preferences: Record<"place" | "time" | "way", MemoryRow[]> = { place: [], time: [], way: [] };
  const facts: MemoryRow[] = [];
  const recent: MemoryRow[] = [];
  const related = input.relatedMemories?.filter(item => item.confirmed_at !== null && !item.superseded_at && !item.superseded_by && item.kind === "long" && canSendToSarashina(item.body)) ?? [];
  const ids = new Set(related.map(item => item.id));
  for (const item of [...related, ...input.memories.filter(item => !ids.has(item.id))]) {
    if (item.confirmed_at === null || item.superseded_at || item.superseded_by || !canSendToSarashina(item.body)) continue;
    if (item.kind === "short") recent.push(item);
    else if (isFactKind(item.context_kind)) facts.push(item);
    else preferences[item.context_kind].push(item);
  }
  return {
    wakeMinutes: profile?.wake_minutes, bedtimeMinutes: profile?.bedtime_minutes,
    ...preferences,
    fact: selectFacts(facts.sort(byFreshness), related.filter(isFactMemory)),
    short: recent.sort(byFreshness).slice(0, SHORT_LIMIT),
  };
}

export type KnownForCall = ReturnType<typeof knownForCall>;

export function selectCallMemories(input: Selection & {
  known?: KnownForCall; recentSummaries: string[]; localMemories: string[];
}) {
  const { place, time, way, fact: long, short, wakeMinutes, bedtimeMinutes } = input.known ?? knownForCall(input);
  const local = uniqueLocalMemories([...place, ...time, ...way, ...long, ...short], input.localMemories.filter(canSendToSarashina));
  const section = (title: string, rows: MemoryRow[]) => rows.length ? [`【${title}】`, ...rows.map(item => `・${item.body}`)] : [];
  const lines = [
    ...input.recentSummaries.filter(canSendToSarashina).slice(0, SUMMARY_LIMIT).map((summary) => `前回までの通話: ${summary}`),
    ...(wakeMinutes !== undefined && bedtimeMinutes !== undefined
      ? [`【もう知っていること】起床は${clockTime(wakeMinutes)}、就寝は${clockTime(bedtimeMinutes)}。同じことを聞き直さない。`] : []),
    ...section("場所", place),
    ...section("時間帯", time),
    ...section("進め方", way),
    ...long.map((item) => `覚えていること: ${item.body}`),
    ...short.map((item) => `最近のこと: ${item.body}`),
    ...local.slice(0, LOCAL_LIMIT).map((item) => `本人の端末の記録: ${item}`),
  ];
  return lines.join("\n") || "まだ記録はない";
}
