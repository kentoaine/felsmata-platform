import { z } from "zod";
import { morningBase, type AnchorKind, type CallRules } from "./call-rules";
import { missedReason } from "./ring-decision";

const DAY = 86_400_000;
const weekday = z.number().int().min(1).max(7);
const kind = z.enum(["morning", "evening"]);
const at = z.number().int().nonnegative();
export const missedCall = z.strictObject({ kind, at, weekday });
export type MissedCall = z.infer<typeof missedCall>;
export function missedLabel(weekday: number, kind: AnchorKind): string {
  return `${"日月火水木金土".charAt(weekday - 1)}曜の${kind === "morning" ? "朝" : "夜"}`;
}

export const missedRule = z.strictObject({
  kind: z.literal("missed"), callKind: kind, at, weekday, reason: missedReason,
  preferredMinutes: z.number().int().min(0).max(1439).nullable(),
});
export type MissedRule = z.infer<typeof missedRule>;

interface HistorySlot {
  answers: boolean[];
  feedback?: Pick<MissedRule, "at" | "reason">;
}

export interface RingHistory {
  slots: Record<string, HistorySlot>;
  morningShifts: NonNullable<CallRules["morningShifts"]>;
  pending?: MissedCall & { until: number };
  missed?: MissedCall;
}

export function slotFor(history: RingHistory, kind: AnchorKind, weekday: number): HistorySlot {
  const key = `${kind}:${String(weekday)}`;
  return history.slots[key] ??= { answers: [] };
}

export function settleAnswer(history: RingHistory, now: number, answered?: AnchorKind): void {
  const pending = history.pending;
  if (pending && (pending.until <= now || pending.kind === answered)) {
    const { kind, weekday, at } = pending;
    const success = pending.kind === answered && now < pending.until;
    const slot = slotFor(history, kind, weekday);
    slot.answers = [...slot.answers, success].slice(-8);
    if (!success) history.missed = { kind, weekday, at };
    delete history.pending;
  }
  if (history.missed && now - history.missed.at > DAY) delete history.missed;
}

export function confirmMissed(history: RingHistory, rule: MissedRule, rules: CallRules | undefined): void {
  const { callKind, weekday, at, reason, preferredMinutes } = rule;
  const slot = slotFor(history, callKind, weekday);
  if (slot.feedback && at <= slot.feedback.at) return;
  slot.feedback = { at, reason };
  if (callKind !== "morning") return;
  const previous = history.morningShifts[weekday] ?? 0;
  const base = rules && morningBase(rules, weekday);
  if (preferredMinutes !== null && base === undefined) throw new Error("missing_wake_target");
  const shift = preferredMinutes !== null && base !== undefined
    ? 15 * Math.round((preferredMinutes - base) / 15)
    : reason === "sleeping" ? previous + 30 : previous;
  history.morningShifts[weekday] = Math.min(180, Math.max(-30, shift));
}
