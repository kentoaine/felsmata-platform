import { atLocal } from "@felsmata/rhythm";
import { z } from "zod";
import { wakeAt, weekdayOf, type AnchorKind, type CallRules } from "./call-rules";
import type { Env } from "./env";
import { askChoice, rateBand } from "./jev";

const MINUTE = 60_000;
export const missedReason = z.enum(["sleeping", "commuting", "busy", "unnoticed", "other"]);
export type MissedReason = z.infer<typeof missedReason>;

const ringState = z.strictObject({
  call_kind: z.enum(["morning", "evening"]),
  day_type: z.enum(["weekday", "weekend"]),
  wake_offset: z.enum(["before_wake", "within_30m", "30m_to_90m", "over_90m", "unknown"]),
  place: z.enum(["home", "work", "away", "unknown"]),
  place_freshness: z.enum(["fresh", "stale", "unknown"]),
  until_next_event: z.enum(["under_20m", "20m_to_60m", "over_60m", "none"]),
  recent_answer_rate: z.enum(["rarely", "sometimes", "usually", "unknown"]),
  last_missed_reason: z.enum(["not_awake", "commuting", "busy", "unnoticed", "other", "none"]),
  missed_streak: z.enum(["0", "1", "2+"]),
});

const ringQuestion = {
  name: "ring",
  state: ringState,
  instructions: "今、電話に出やすいか。unknown や古い場所は材料にせず、過去の理由を今回の理由と決めつけない。",
  criteria: {
    ring: "話す余裕がありそうなとき。控える材料がないときも鳴らす。",
    notify: "次の予定が近い、応答が少ないなど、本人から始める方がよさそうなときは通知にする。",
    skip: "今は早い、移動中の可能性があるなど、少し待てば話しやすくなりそうなときは見送る。",
  },
};
export type RingDecision = keyof typeof ringQuestion.criteria;

function wakeOffset(rules: CallRules, date: string, weekday: number, now: number) {
  const wake = wakeAt(rules, weekday);
  if (wake === undefined) return "unknown";
  const elapsed = now - atLocal(date, wake, rules.timeZone);
  return elapsed < 0 ? "before_wake" : elapsed <= 30 * MINUTE ? "within_30m" : elapsed <= 90 * MINUTE ? "30m_to_90m" : "over_90m";
}

function eventDistance(rules: CallRules, now: number) {
  const next = Math.min(...rules.busy.filter(({ start }) => start > now).map(({ start }) => start));
  if (!Number.isFinite(next)) return "none";
  return next - now < 20 * MINUTE ? "under_20m" : next - now <= 60 * MINUTE ? "20m_to_60m" : "over_60m";
}

export async function chooseRing(
  env: Pick<Env, "TYPESAFE_API_KEY" | "JEV_MODEL">, rules: CallRules, kind: AnchorKind, date: string, now: number,
  answers: readonly boolean[], reason?: MissedReason,
): Promise<RingDecision | undefined> {
  if (!rules.aiConsent) return;
  return askChoice(env, ringQuestion, (): z.infer<typeof ringState> => {
    const weekday = weekdayOf(date);
    const place = rules.place && rules.place.observedAt <= now ? rules.place : undefined;
    return {
      call_kind: kind,
      day_type: weekday === 1 || weekday === 7 ? "weekend" : "weekday",
      wake_offset: wakeOffset(rules, date, weekday, now),
      place: place?.label ?? "unknown",
      place_freshness: !place ? "unknown" : now - place.observedAt <= 60 * MINUTE ? "fresh" : "stale",
      until_next_event: eventDistance(rules, now),
      recent_answer_rate: answers.length ? rateBand(answers.filter(Boolean).length / answers.length) : "unknown",
      last_missed_reason: reason === "sleeping" ? "not_awake" : reason ?? "none",
      missed_streak: answers.at(-1) !== false ? "0" : answers.at(-2) === false ? "2+" : "1",
    };
  });
}
