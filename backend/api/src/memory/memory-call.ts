import { z } from "zod";
import { preference, routine } from "./context-items";
import type { Env } from "../env";
import type { Proposal } from "./life-context";
import { memoryContext, placeName, replacement, replacementQuestion } from "./memory-context";
import { intake, localStatements, MAX_INTAKE, type Pending, type Seed } from "./memory-intake";
import { matchSemantic, memoryKey, relationFields, type Known, type Match } from "./memory-matching";
import type { MemoryRow } from "../models";

const place = memoryContext.options[0];
const attributes = z.union([
  place.extend({ context: place.shape.context.extend({ name: placeName.nullable() }) }),
  memoryContext.options[1], memoryContext.options[2],
  z.strictObject({ contextKind: z.literal("routine"), context: routine.safeExtend({ blocksCalls: z.boolean() }) }),
]);
export const extractedMemory = z.preprocess(value => value ?? null, z.strictObject({
  attributes, ...relationFields,
}).nullable());
export const memoryInfo = z.union(memoryContext.options.map(({ shape }) => z.strictObject({
  ...shape,
  basis: z.enum(["said", "inferred"]), confidence: z.int().min(0).max(100),
  replacement: replacement.optional(), question: z.string().optional(),
})));
type Memory = z.infer<typeof memoryContext>;
type Ordinary = { title: string; memory?: z.infer<typeof extractedMemory> };

function seed(statement: string, value: Memory, match?: Match): Seed {
  const basis = "user_said";
  const { contextKind, context } = value;
  if (contextKind === "time" || contextKind === "place") {
    return { kind: "preference", statement, basis, structured: preference.parse({ contextKind, context }) };
  }
  return { kind: value.contextKind === "way" ? "work_style" : "project", statement, basis, structured: null, match };
}

function fromExtraction({ title, memory }: Ordinary, neighbors: MemoryRow[], transcript: string): Seed {
  if (!memory) {
    const [local] = localStatements(title);
    if (local && memoryKey(local.statement) === memoryKey(title)) return local;
    return seed(title, { contextKind: "fact", context: null });
  }
  const shape = memory.attributes;
  if (shape.contextKind === "routine") {
    return { kind: "routine", statement: title, structured: shape.context, basis: "user_said" };
  }
  if (shape.contextKind === "place") {
    const { name, ...context } = shape.context;
    return seed(title, { contextKind: "place", context: name ? { ...context, name } : context });
  }
  return seed(title, shape, matchSemantic(memory, neighbors, transcript));
}

function toMemory(item: Pending): Memory {
  if (item.structured && "contextKind" in item.structured) return item.structured;
  return { contextKind: item.kind === "work_style" ? "way" : "fact", context: null };
}

type Review = { title: string; memoryChange?: Proposal["memoryChange"]; memoryInfo?: z.infer<typeof memoryInfo>; task?: true };
type CallInput = {
  ordinary: Ordinary[]; proposals: Proposal[]; known: Known; neighbors: MemoryRow[]; transcript: string;
  observedAt: string; consent: boolean; supportsChanges: boolean;
};

export function localCallPreferences(replies: string[]) {
  return localStatements(replies.join("\n")).flatMap(row =>
    row.kind === "preference" ? [{ title: row.statement }] : []);
}

export async function reviewCallMemories(env: Env, input: CallInput) {
  const { ordinary, proposals, known, neighbors, observedAt, consent } = input;
  const extracted = ordinary.map(row => fromExtraction(row, neighbors, input.transcript));
  const structured = new Map(extracted.filter(row => row.structured).map(row => [memoryKey(row.statement), row]));
  const candidates: (Seed | null)[] = proposals.map(({ title, memoryChange: change, replacement }) => {
    if (!("contextKind" in change)) return null;
    const candidate = seed(title, change, replacement);
    return candidate.structured || replacement ? candidate : structured.get(memoryKey(title)) ?? candidate;
  });
  const proposed = new Set(proposals.map(row => memoryKey(row.title)));
  candidates.push(...extracted.filter(row => !proposed.has(memoryKey(row.statement))));
  const outcomes = await intake(env, { candidates: candidates.slice(0, MAX_INTAKE), known, observedAt, consent });
  const context: Pending[] = [];
  const reviews = new Map<string, Review>();
  const touched = new Set<string>();
  for (const [index, outcome] of outcomes.entries()) {
    const proposal = proposals[index];
    if (proposal?.memoryChange.action === "remove") {
      const { id } = proposal.memoryChange;
      if (!touched.has(id)) reviews.set(memoryKey(proposal.title), proposal);
      touched.add(id);
      continue;
    }
    if (outcome.status === "task") {
      reviews.set(memoryKey(outcome.task.title), { title: outcome.task.title, task: true });
      continue;
    }
    if (outcome.status !== "pending") continue;
    const { item } = outcome;
    const { statement: title, replacement: change, confidence } = item;
    if (change && touched.has(change.id)) continue;
    if (change) touched.add(change.id);
    if (item.kind === "routine" || item.kind === "commitment" || (change && !input.supportsChanges)) {
      context.push(item);
      continue;
    }
    const shape = toMemory(item);
    const info = {
      ...shape, basis: "said" as const, confidence,
      ...(change ? { replacement: change, question: replacementQuestion(change, title) } : {}),
    };
    const memoryChange: Proposal["memoryChange"] | undefined = change
      ? { action: "update", id: change.id, before: change.before, ...shape }
      : proposal ? { action: "add", ...shape } : undefined;
    reviews.set(memoryKey(title), { title, memoryInfo: info, memoryChange });
  }
  return { reviews, context };
}
