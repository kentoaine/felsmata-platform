import { z } from "zod";
import { commitment, contextText, preference, routine } from "./context-items";
import type { Db } from "../db";
import { withinDeadline } from "../http";
import { byFreshness, type Replacement } from "./memory-context";
import { memoryRow, type MemoryRow } from "../models";

const schedule = z.discriminatedUnion("kind", [
  z.object({ id: z.uuid(), statement: z.string(), kind: z.literal("routine"), structured: routine }),
  z.object({ id: z.uuid(), statement: z.string(), kind: z.literal("commitment"), structured: commitment }),
]);
export type Schedule = z.infer<typeof schedule>;
export const intakeMemories = z.object({ memories: memoryRow.array().max(500), schedules: schedule.array().max(200) });
export type Known = z.infer<typeof intakeMemories>;
export type Match = "same" | "discard" | Replacement | undefined;
type Preference = z.infer<typeof preference>;
type Weekly = Pick<z.infer<typeof routine>, "startMinute" | "endMinute"> & { weekdays: number[] | null };

export function memoryKey(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{Cf}]/gu, "").replace(/[。.！!？?]+$/u, "");
}

export async function knownAtIntake(db: Db): Promise<Known> {
  const [memories, schedules] = await Promise.all([
    withinDeadline(1000, signal => db.select("fm_memories",
      "select=*&kind=eq.long&confirmed_at=not.is.null&superseded_by=is.null&superseded_at=is.null&order=confirmed_at.desc,id.asc&limit=500",
      memoryRow, signal)),
    withinDeadline(1000, signal => db.select("fm_context_items",
      "select=id,statement,kind,structured&status=eq.accepted&kind=in.(routine,commitment)&superseded_at=is.null"
        + "&structured=not.is.null&or=(expires_at.is.null,expires_at.gt.now)&order=created_at.desc,id.asc&limit=200",
      schedule, signal)),
  ]);
  return { memories: (memories ?? []).filter(activeMemory), schedules: schedules ?? [] };
}

export function activeMemory(item: MemoryRow) {
  return item.kind === "long" && item.confirmed_at !== null && !item.superseded_by && !item.superseded_at;
}

function days(window: Weekly) {
  return window.weekdays ? [...window.weekdays].sort() : [1, 2, 3, 4, 5, 6, 7];
}

function weekWindows(window: Weekly) {
  const width = (window.endMinute - window.startMinute + 1440) % 1440 || 1440;
  return days(window).flatMap(day => {
    const start = (day - 1) * 1440 + window.startMinute;
    const end = start + width;
    return end <= 10080 ? [{ start, end }] : [{ start, end: 10080 }, { start: 0, end: end - 10080 }];
  });
}

function sameWeek(a: Weekly, b: Weekly) {
  return a.startMinute === b.startMinute && a.endMinute === b.endMinute && days(a).join() === days(b).join();
}

function overlapsWeek(a: Weekly, b: Weekly) {
  const right = weekWindows(b);
  return weekWindows(a).some(x => right.some(y => x.start < y.end && y.start < x.end));
}

function comparePreference(a: Preference, b: Preference) {
  if (a.context.load !== "any" && b.context.load !== "any" && a.context.load !== b.context.load) return;
  let exact = false;
  if (a.contextKind === "place" && b.contextKind === "place") {
    if (a.context.place !== b.context.place) return;
    const first = memoryKey(a.context.name ?? "");
    const second = memoryKey(b.context.name ?? "");
    if (first && second && first !== second) return;
    exact = first === second;
  } else if (a.contextKind === "time" && b.contextKind === "time") {
    if (!overlapsWeek(a.context, b.context)) return;
    exact = sameWeek(a.context, b.context);
  } else return;
  if (a.context.stance !== b.context.stance) return "contradicts";
  return exact && a.context.load === b.context.load ? "same" : "refines";
}

export function matchPreference(candidate: Preference, memories: MemoryRow[]): Match {
  let best: Replacement | undefined;
  for (const row of memories) {
    if (!activeMemory(row) || row.context_kind !== candidate.contextKind) continue;
    const current = preference.safeParse({ contextKind: row.context_kind, context: row.context });
    if (!current.success) continue;
    const relation = comparePreference(candidate, current.data);
    if (relation === "same") return "same";
    if (relation && (!best || (best.relation === "refines" && relation === "contradicts"))) {
      best = { target: "memory", id: row.id, before: row.body, relation };
    }
  }
  return best;
}

type ScheduleInput = Omit<Extract<Schedule, { kind: "routine" }>, "id"> | Omit<Extract<Schedule, { kind: "commitment" }>, "id">;

function compareSchedule(a: ScheduleInput, b: Schedule) {
  const sameName = memoryKey(a.statement) === memoryKey(b.statement);
  if (a.kind === "routine" && b.kind === "routine") {
    if (sameWeek(a.structured, b.structured) && sameName) {
      return !!a.structured.blocksCalls === !!b.structured.blocksCalls ? "same" : "refines";
    }
    if (overlapsWeek(a.structured, b.structured)) return sameName ? "refines" : "contradicts";
  }
  if (a.kind === "commitment" && b.kind === "commitment") {
    if (a.structured.start === b.structured.start && sameName) {
      if (a.structured.end === b.structured.end) return "same";
      return !a.structured.end || !b.structured.end ? "refines" : "contradicts";
    }
    if (a.structured.start === b.structured.start ||
      (a.structured.start < (b.structured.end ?? b.structured.start) && b.structured.start < (a.structured.end ?? a.structured.start))) {
      return "contradicts";
    }
  }
  return;
}

export function matchSchedule(candidate: ScheduleInput, schedules: Schedule[]): Match {
  let best: Replacement | undefined;
  for (const row of schedules) {
    const relation = compareSchedule(candidate, row);
    if (relation === "same") return "same";
    if (relation && !best) best = { target: "context", id: row.id, before: row.statement, relation };
  }
  return best;
}

function pairs(text: string) {
  const value = Array.from(memoryKey(text));
  return new Set(value.slice(1).map((letter, i) => (value[i] ?? "") + letter));
}

export function semanticNeighbors(memories: MemoryRow[], text: string) {
  const semantic = memories.filter(row => activeMemory(row) && (!row.context_kind || row.context_kind === "fact" || row.context_kind === "way")
    && row.body.length <= 400 && contextText(row.body)).sort(byFreshness);
  const words = pairs(text);
  const matches = semantic.map(row => {
    const terms = pairs(row.body);
    const count = [...terms].filter(term => words.has(term)).length;
    return { row, overlap: count / Math.max(1, terms.size) };
  }).filter(match => match.overlap > 0).sort((a, b) => b.overlap - a.overlap);
  const recent = ["way", "fact"].flatMap(kind => semantic.filter(row => (row.context_kind ?? "fact") === kind).slice(0, 3));
  return [...new Set([...recent, ...matches.map(match => match.row)])].slice(0, 12);
}

export function numberedMemories(rows: MemoryRow[]) {
  return rows.map((item, index) => ({
    index, kind: item.context_kind ?? "fact", body: item.body, observedAt: item.observed_at ?? item.created_at,
  }));
}

const indices = z.preprocess(value => value === undefined ? [] : value, z.int().min(0).max(11).array().max(12));
export const relationFields = {
  duplicates: indices, contradictions: indices, refinements: indices,
};
export const matchingInstructions = [
  "memories は本人が確認した記憶。候補ごとに同じ内容の番号を duplicates、矛盾する番号を contradictions、より具体的になった番号を refinements の別々の配列にする。該当なしは空配列。番号は入力の index だけを使う。",
  "終わった・変えた・移った・今は〜だけ、のような明示的な言葉があるときだけ矛盾とする。新しいというだけ、日付が違うだけ、進み具合の報告は矛盾としない。",
  "来週・昨日などは今日ではなく観測した日を基準に絶対日付に直す。固有名と数は保つ。判断に迷う話を残さない。",
].join("\n");

type Relations = { duplicates: number[]; contradictions: number[]; refinements: number[] };
export function matchSemantic(relations: Relations, known: MemoryRow[], evidence: string): Match {
  if (relations.duplicates.length) return "same";
  const { contradictions, refinements } = relations;
  if (!contradictions.length && !refinements.length) return;
  const index = contradictions[0] ?? refinements[0];
  const row = index === undefined ? undefined : known[index];
  if (!row || contradictions.length + refinements.length !== 1 || !activeMemory(row)) return "discard";
  if (contradictions.length && !/終わっ|終了|やめ|辞め|変え|変わっ|変更|移っ|移転|替え|切り替|なくなっ|ではなく|今は.{0,40}(だけ|のみ)|もう.{0,30}ない|no longer|switched|moved to/iu.test(evidence)) return "discard";
  return { target: "memory", id: row.id, before: row.body, relation: contradictions.length ? "contradicts" : "refines" };
}
