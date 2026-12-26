import { z } from "zod";
import { anchorBase, type AnchorBases, type AnchorKind, type WeekdayShifts } from "./call-rules";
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
  adjustsTime: z.literal(true).optional(),
}).transform(rule => {
  // 以前の夜の「記録だけ」には希望時刻があっても、時刻変更の承認は含まれない。
  return rule.callKind === "evening" && !rule.adjustsTime ? { ...rule, preferredMinutes: null } : rule;
});
export type MissedRule = z.infer<typeof missedRule>;

export function preferredTime({ callKind, preferredMinutes }: Pick<MissedRule, "callKind" | "preferredMinutes">): number | null {
  if (preferredMinutes === null) return null;
  return callKind === "evening" && preferredMinutes < 12 * 60 ? preferredMinutes + 1440 : preferredMinutes;
}

interface HistorySlot {
  answers: boolean[];
  feedback?: Pick<MissedRule, "at" | "reason">;
}

export interface RingHistory {
  slots: Record<string, HistorySlot>;
  morningShifts: WeekdayShifts;
  eveningShifts?: WeekdayShifts;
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

const limits = {
  morning: { min: -30, max: 180 },
  evening: { min: -120, max: 120 },
};

export function confirmMissed(history: RingHistory, rule: MissedRule, rules: AnchorBases): void {
  const { callKind, weekday, at, reason } = rule;
  const slot = slotFor(history, callKind, weekday);
  if (slot.feedback && at <= slot.feedback.at) return;
  slot.feedback = { at, reason };
  const preferred = preferredTime(rule);
  let shift: number;
  if (preferred === null) {
    if (callKind !== "morning" || reason !== "sleeping") return;
    shift = (history.morningShifts[weekday] ?? 0) + 30;
  } else {
    const base = anchorBase(rules, callKind, weekday);
    if (base === undefined) {
      if (callKind === "morning") throw new Error("missing_wake_target");
      return;
    }
    shift = 15 * Math.round((preferred - base) / 15);
  }
  const { min, max } = limits[callKind];
  const shifts = history[`${callKind}Shifts`] ??= {};
  shifts[weekday] = Math.min(max, Math.max(min, shift));
}
