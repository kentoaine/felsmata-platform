import { z } from "zod";
import { AI_CONSENT_VERSION, MEMORY_SHAPE_VERSIONS } from "../ai/ai-consent";
import { commitment, contextBasis, contextKind, contextText, preference, quotable, routine } from "./context-items";
import type { Env } from "../env";
import { withinDeadline } from "../http";
import { askChoice } from "../ai/jev";
import type { Replacement } from "./memory-context";
import { activeMemory, matchPreference, matchSchedule, memoryKey, type Known, type Match } from "./memory-matching";
import { compact, spokenWindow } from "../planning/placement-rule";

export const MAX_INTAKE = 8;
type Calendar = z.infer<typeof routine> | z.infer<typeof commitment>;
type Preference = z.infer<typeof preference>;
export type Seed = {
  kind: z.infer<typeof contextKind> | "task";
  statement: string;
  structured: Preference | Calendar | null;
  basis: z.infer<typeof contextBasis>;
  evidence?: string | null;
  due_at?: string | null;
  observed_at?: string;
  reference_hash?: string;
  match?: Match;
};
export type Pending = Omit<Seed, "kind" | "match" | "due_at"> & {
  kind: z.infer<typeof contextKind>;
  confidence: number;
  observed_at: string;
  replacement?: Replacement;
};
type Outcome =
  | { status: "discard" | "same" | "limit" }
  | { status: "task"; task: { title: string; due_at: string | null; evidence: string | null } }
  | { status: "pending"; item: Pending };

const criteria = {
  place_preference: "場所の区分で向き不向きが違う",
  time_preference: "時間帯で向き不向きが違う",
  routine: "繰り返し時間を空ける予定",
  commitment: "一度だけ時間を空ける予定",
  way: "本人の作業の進め方に関する継続的な好み",
  fact: "今後の作業にも関係する事実",
  task: "本人がこれから行う用事",
  discard: "一時的で計画に残す必要がない",
};
type Shape = keyof typeof criteria;
const features = z.strictObject({
  timing: z.enum(["fixed", "window", "unspecified"]),
  repeats: z.boolean(), hasPlace: z.boolean(), preference: z.boolean(), method: z.boolean(),
  actionable: z.boolean(), durable: z.boolean(), basis: contextBasis,
});
type Jev = Pick<Env, "TYPESAFE_API_KEY" | "JEV_MODEL">;

function kindOf(seed: Seed): Shape {
  switch (seed.kind) {
    case "preference": return preference.safeParse(seed.structured).data?.contextKind === "place" ? "place_preference" : "time_preference";
    case "work_style": return "way";
    case "project": return "fact";
    default: return seed.kind;
  }
}

async function shapeOf(env: Jev, seed: Seed, consent: boolean) {
  const kind = kindOf(seed);
  let confidence = 0;
  if (!consent || !MEMORY_SHAPE_VERSIONS.includes(AI_CONSENT_VERSION) || !env.TYPESAFE_API_KEY?.trim()) return { kind, confidence };
  const chosen = await withinDeadline(3000, () => askChoice(env, {
    name: "memory_shape", criteria, state: features,
    instructions: "取り出した候補の区分から、本人に何として確認するかを一つ選ぶ。固定の予定、作業の向き不向き、個別の用事を区別する。",
    onConfidence: value => { confidence = Math.round(value * 100); },
  }, (): z.infer<typeof features> => ({
    timing: kind === "routine" || kind === "commitment" ? "fixed" : kind === "time_preference" ? "window" : "unspecified",
    repeats: kind === "routine", hasPlace: kind === "place_preference", preference: seed.kind === "preference", method: kind === "way",
    actionable: kind === "task", durable: kind !== "task" && kind !== "commitment", basis: seed.basis,
  })));
  if (!chosen) return { kind, confidence: 0 };
  if (chosen !== kind && chosen !== "discard" && (seed.structured || !["way", "fact", "task"].includes(chosen))) {
    return { kind, confidence: 0 };
  }
  return { kind: chosen, confidence };
}

function checkedContext(kind: Shape, seed: Seed, known: Known) {
  const { statement, structured } = seed;
  if (kind === "place_preference" || kind === "time_preference") {
    const value = preference.safeParse(structured).data;
    if (!value || (value.contextKind === "place" && value.context.name && !quotable(value.context.name))) return;
    return { kind: "preference", structured: value, match: matchPreference(value, known.memories) } as const;
  }
  if (kind === "routine" || kind === "commitment") {
    if (structured === null) return { kind, structured, match: undefined };
    if (kind === "routine") {
      const value = routine.safeParse(structured).data;
      if (value) return { kind, structured: value, match: matchSchedule({ kind, statement, structured: value }, known.schedules) };
    } else {
      const value = commitment.safeParse(structured).data;
      if (value) return { kind, structured: value, match: matchSchedule({ kind, statement, structured: value }, known.schedules) };
    }
    return;
  }
  return { kind: kind === "way" ? "work_style" : "project", structured: null, match: seed.match } as const;
}

const places = [
  ["自宅", "home"], ["家", "home"], ["学校", "work"], ["職場", "work"], ["出先", "away"], ["図書館", "other"],
] as const;

export function localPreference(statement: string): Preference | undefined {
  const text = compact(statement);
  const match = /^(.*?)(?:で(?:は)?|は|が)(重い|軽い)?(?:作業|勉強|課題)?(?:が|に|を)?(集中しやすい|集中しにくい|進む|進まない|向く|向かない|避けたい)(?:です)?$/u.exec(text);
  if (!match?.[1] || !match[3]) return;
  const load = match[2] === "重い" ? "heavy" : match[2] === "軽い" ? "light" : "any";
  const stance = /しにくい|ない|避け/u.test(match[3]) ? "avoid" : "suits";
  const anchor = match[1];
  for (const [name, kind] of places) {
    if (anchor === name) return { contextKind: "place", context: { place: kind, name: kind === "other" ? name : undefined, load, stance } };
  }
  const window = /^(平日|週末|毎日)?(?:の)?(朝|午前|午後|\d{1,2}(?:時|:\d\d)(?:から|~|〜)\d{1,2}(?:時|:\d\d)(?:まで)?)$/u.exec(anchor);
  if (!window?.[2]) return;
  const [startMinute, end] = spokenWindow(window[2]);
  if (startMinute === undefined || end === undefined || startMinute < 0 || end < 0 || startMinute === end) return;
  const weekdays = window[1] === "平日" ? [2, 3, 4, 5, 6] : window[1] === "週末" ? [1, 7] : null;
  return { contextKind: "time", context: { startMinute, endMinute: end || 1440, weekdays, load, stance } };
}

export function localStatements(text: string): Seed[] {
  return text.split(/[。\n]+/u).map(line => line.trim())
    .filter(line => line.length > 1 && line.length <= 200 && contextText(line)
      && !/^(本人|相手|user|assistant)[:：]|来週|昨日|明日|今日|今度|明後日|来月/iu.test(line))
    .slice(0, MAX_INTAKE)
    .map(statement => {
      const structured = localPreference(statement);
      const method = /進め方|先に|から始め|順番|分けて|まとめて|が好き|しやすい/u.test(statement);
      return { kind: structured ? "preference" : method ? "work_style" : "project",
        statement, basis: "user_said", structured: structured ?? null };
    });
}

type Intake = {
  candidates: readonly (Seed | null)[]; known: Known; observedAt: string; consent: boolean; confirmedKind?: boolean;
};

export async function intake(env: Jev, { candidates, known, observedAt, consent, confirmedKind }: Intake): Promise<Outcome[]> {
  const seen = new Set(known.memories.filter(activeMemory).map(row => memoryKey(row.body)));
  const outcomes = await Promise.all(candidates.map(async (seed, index): Promise<Outcome> => {
    if (index >= MAX_INTAKE) return { status: "limit" };
    if (!seed || !contextText(seed.statement) || !seed.statement.trim() || seed.statement.length > 200
      || (seed.evidence && !quotable(seed.evidence)) || seed.match === "discard") return { status: "discard" };
    const key = memoryKey(seed.statement) + (seed.kind === "routine" || seed.kind === "commitment" ? JSON.stringify(seed.structured) : "");
    if (seen.has(key) || seed.match === "same") return { status: "same" };
    const checked = seed.structured ? checkedContext(kindOf(seed), seed, known) : undefined;
    if (seed.structured && !checked) return { status: "discard" };
    if (checked?.match === "same") return { status: "same" };
    seen.add(key);
    const choice = await shapeOf(env, seed, consent);
    const { kind, confidence } = confirmedKind && choice.kind !== kindOf(seed) ? { kind: kindOf(seed), confidence: 0 } : choice;
    const { statement, evidence, basis, reference_hash } = seed;
    if (kind === "discard") return { status: "discard" };
    if (kind === "task") {
      if (statement.length > 120) return { status: "discard" };
      return { status: "task", task: { title: statement, due_at: seed.due_at ?? null, evidence: evidence ?? null } };
    }
    const row = checked ?? checkedContext(kind, seed, known);
    if (!row || row.match === "discard") return { status: "discard" };
    if (row.match === "same") return { status: "same" };
    return { status: "pending", item: {
      kind: row.kind, structured: row.structured, statement, evidence: evidence ?? null, basis, reference_hash,
      confidence, observed_at: seed.observed_at ?? observedAt, replacement: row.match,
    } };
  }));
  const replaced = new Set<string>();
  return outcomes.map(outcome => {
    if (outcome.status !== "pending" || !outcome.item.replacement) return outcome;
    const { target, id } = outcome.item.replacement;
    const key = target + ":" + id;
    if (replaced.has(key)) return { status: "same" };
    replaced.add(key);
    return outcome;
  });
}
