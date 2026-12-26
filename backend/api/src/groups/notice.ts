import { z } from "zod";
import { provider } from "../connectors/connector";
import { axisBand } from "../models";

export const noticeTargets = z.partialRecord(provider, z.number().int().positive())
  .refine(targets => Object.keys(targets).length > 0);
export const noticeRevision = z.string().regex(/^[a-f0-9]{64}$/u);

const axes = { sleep: axisBand.optional(), schedule: axisBand.optional() };
const facts = z.strictObject({
  today: z.strictObject({ level: z.literal("low"), ...axes }),
  baseline: z.strictObject({ level: z.enum(["low", "steady", "good"]), ...axes }),
}).refine(({ today, baseline }) =>
  (today.sleep === undefined) === (baseline.sleep === undefined)
  && (today.schedule === undefined) === (baseline.schedule === undefined));

export const noticeQuestion = {
  name: "notify",
  state: facts,
  instructions: "今日と普段の余裕の段階を比べ、会議への参加が厳しい可能性をチームに知らせてよいか。欠席の判断はしない。",
  criteria: {
    allow: "今日の総合が低く、普段の段階も踏まえて会議への参加が厳しい可能性が高い。",
    skip: "知らせる根拠が弱い、または判断に迷う。",
  },
};
export const noticeDecision = z.strictObject({ targets: noticeTargets, facts, facts_revision: noticeRevision });
export const noticeCandidate = z.strictObject({ group_id: z.uuid(), user_id: z.uuid() });
export type NoticeKey = z.infer<typeof noticeCandidate> & { day: string };
export type NoticeResult = "sent" | "skipped" | "failed" | "rate_limited" | "unknown";

// 表示名に改行・メンション・絵文字などを含むときも、見本と投稿で同じ呼び方をする。
export function conditionNoticeText(displayName: string, level: "low") {
  z.literal("low").parse(level);
  const name = displayName.trim();
  const label = /^[\p{L}\p{M}\p{N} ・.&'’-]{1,40}$/u.test(name)
    && !/[\p{Extended_Pictographic}\u20e3]/u.test(name) ? name : "メンバー";
  return `${label}さんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。`;
}
