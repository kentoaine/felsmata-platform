import { z } from "zod";
import { ladderInput, type CallRules } from "./call-rules";

function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const instant = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value));
const timeSpan = z.object({ start: instant, end: instant });

/** `PUT /v1/calls/schedule` の本文。予定はタイトルを含めず、時間帯だけを受け取る。 */
export const callRulesInput = z.object({
  timeZone: z.string().max(64).refine(knownTimeZone),
  morningMinutes: z.number().int().min(240).max(780).nullable(),
  eveningMinutes: z.number().int().min(1080).max(1560).nullable(),
  bedtimeMinutes: z.number().int().min(1200).max(1680),
  busy: timeSpan.extend({ prepareAt: instant.optional(), coveredInMorning: z.boolean().optional() })
    .refine(span => span.prepareAt === undefined || span.prepareAt < span.start).array().max(400),
  avoidCalls: timeSpan.array().max(400).optional(),
  checkinAfter: instant.array().max(24),
  wakeMinutesByWeekday: z.array(z.number().int().min(0).max(1439).multipleOf(15)).length(7).optional(),
  place: z.strictObject({ label: z.enum(["home", "work", "away"]), observedAt: instant }).optional(),
  aiConsent: z.boolean().optional(),
  ladder: ladderInput.optional(),
});
export type CallRulesInput = z.input<typeof callRulesInput>;
export type ScheduleUpdate = z.output<typeof callRulesInput> & Pick<CallRules, "morningCallAuto" | "eveningCallAuto" | "wakeMinutes" | "agreedPlan">
  & { onboarded: boolean; ringForCalls?: boolean; ringUpdatedAt?: number };
