import { z } from "zod";

const preference = {
  stance: z.enum(["suits", "avoid"]),
  load: z.enum(["heavy", "light", "any"]),
};

export const placeKind = z.enum(["home", "work", "away", "other"]);
export type PlaceKind = z.infer<typeof placeKind>;

/** 本人が呼ぶ場所の名前（例 図書館、研究室）。座標や住所の番地に見える文字列は受け取らない。 */
export const placeName = z.string().trim().min(1).max(20)
  .refine(name => !/[\p{Cc}\p{Cf}]/u.test(name) && !/\d+[.,．]\d+|\d+(?:-\d+){1,}|丁目|番地/u.test(name.normalize("NFKC")));

export const weekdays = z.array(z.int().min(1).max(7)).min(1).max(7).refine(days => new Set(days).size === days.length);

export const memoryContext = z.discriminatedUnion("contextKind", [
  z.strictObject({
    contextKind: z.literal("place"),
    context: z.strictObject({
      place: placeKind.describe("自宅、学校・職場、出先、その他の順"),
      name: placeName.optional().describe("本人が言った場所の呼び名（例 図書館、研究室）。種類だけの話なら省く。住所や座標は書かない"),
      ...preference,
    }),
  }),
  z.strictObject({
    contextKind: z.literal("time"),
    context: z.strictObject({
      startMinute: z.int().min(0).max(1439),
      endMinute: z.int().min(1).max(1440).describe("終了は含まない。開始より小さいときは翌日。同じ値は不可"),
      weekdays: weekdays.nullable().describe("開始日の曜日。日曜1〜土曜7、重複なし。曜日を問わない場合はnull"),
      ...preference,
    }).refine(({ startMinute, endMinute }) => startMinute !== endMinute),
  }),
  z.strictObject({ contextKind: z.enum(["way", "fact"]), context: z.null() }),
]);

const timestamp = z.iso.datetime({ offset: true }).nullable();
export const memorySource = z.enum(["call", "mcp", "paste", "share", "answer", "introduction", "manual", "observed"]);
export const replacement = z.strictObject({
  target: z.enum(["memory", "context"]), id: z.uuid(), before: z.string().min(1).max(400),
  relation: z.enum(["refines", "contradicts"]),
});
export type Replacement = z.infer<typeof replacement>;

export function replacementQuestion(change: Replacement, statement: string) {
  return change.relation === "contradicts"
    ? `前は「${change.before}」と聞きました。今は「${statement}」ですか？`
    : `「${change.before}」を「${statement}」に更新しますか？`;
}

export const memoryProvenance = z.object({
  source: memorySource, basis: z.enum(["said", "inferred", "observed"]), confidence: z.int().min(0).max(100),
  observed_at: timestamp, confirmed_at: timestamp, last_used_at: timestamp, superseded_at: timestamp, superseded_by: z.uuid().nullable(),
}).partial();
export type MemoryOrigin = z.infer<typeof memoryProvenance> & { id?: string; created_at: string };

export function staleInference(row: MemoryOrigin, now = Date.now()) {
  return row.basis === "inferred" && !row.confirmed_at && Date.parse(row.created_at) < now - 90 * 86_400_000;
}

export function byFreshness(a: MemoryOrigin, b: MemoryOrigin) {
  return Number(staleInference(a)) - Number(staleInference(b))
    || Date.parse(b.confirmed_at ?? b.created_at) - Date.parse(a.confirmed_at ?? a.created_at);
}

export const memoryColumns = z.union([
  z.object({ context_kind: z.null().optional(), context: z.null().optional() }),
  ...memoryContext.options.map(({ shape }) => z.object({ context_kind: shape.contextKind, context: shape.context })),
]).and(memoryProvenance);
