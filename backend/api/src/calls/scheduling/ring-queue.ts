import { planDateFor } from "@felsmata/rhythm";
import { allowsCall, lastCallAt, nextLadderTime, ringPolicy, type AnchorKind, type CallRules, type Placed } from "./call-rules";
import { requiredNotice, subjectKey } from "./ring-decision";

const LATE_LIMIT_MS = 10 * 60_000;

export type RingKind = Placed["kind"];

export interface ScheduledCall extends Placed {
  generation?: number;
  /** 本人が「試しに鳴らす」で入れた着信。アプリが規則を送り直しても残す。 */
  test?: true;
  reconsiderFrom?: number;
}

export function isAnchor(kind: RingKind): kind is AnchorKind {
  return kind === "morning" || kind === "evening";
}

const priority = ["test", "mustToday", "at_risk", "anchor", "before_event", "action", "checkin", "on_track"] as const;

function order({ subject, test, kind }: ScheduledCall) {
  if (test) return priority.indexOf("test");
  if (subject?.type === "action" && subject.mustToday) return priority.indexOf("mustToday");
  if (isAnchor(kind)) return priority.indexOf("anchor");
  return priority.indexOf(subject?.type ?? "checkin");
}

function queuedFrom(call: ScheduledCall) {
  return call.queuedFrom ?? call.focusDeferredFrom ?? call.at;
}

export function upcoming(calls: readonly ScheduledCall[], now: number): ScheduledCall[] {
  const seen = new Set<string>();
  return calls
    .filter(call => call.subject?.type !== "action" || now < call.subject.dueAt)
    .filter(call => call.subject || call.kind === "nudge" ? now - call.at <= ringPolicy.expiry : call.at > now - LATE_LIMIT_MS)
    .filter(call => {
      const key = `${String(call.at)}:${call.subject ? subjectKey(call) : ""}`;
      return !seen.has(key) && seen.add(key);
    })
    .sort((a, b) => {
      if (a.at !== b.at) return a.at - b.at;
      const waiting = requiredNotice(a.subject) && requiredNotice(b.subject);
      return (waiting && queuedFrom(a) - queuedFrom(b)) || order(a) - order(b);
    });
}

export function deferLadder(rules: CallRules, waiting: readonly ScheduledCall[], from: number, now: number, notifyOnly: boolean): ScheduledCall[] {
  const regular = nextLadderTime(rules, from);
  const deferred: ScheduledCall[] = [];
  for (const call of waiting) {
    if (call.test) continue;
    const at = call.kind === "evening" ? nextLadderTime(rules, from, call.kind) : regular;
    if (at === undefined || at <= now) continue;
    const date = planDateFor(new Date(at).toISOString(), rules.timeZone);
    if (isAnchor(call.kind) && notifyOnly && call.date === date) {
      deferred.push({ at, date, kind: call.kind, retry: "notify" });
      continue;
    }
    if (date !== rules.ladder?.plan?.date) continue;
    const type = call.subject?.type;
    if (type !== "action" && type !== "at_risk" && type !== "on_track") continue;
    deferred.push({ ...call, at, queuedFrom: queuedFrom(call), focusDeferredFrom: undefined,
      notifyOnly: notifyOnly || type === "action" ? true : call.notifyOnly });
  }
  return deferred;
}

export function canSend(call: ScheduledCall, rules: CallRules | undefined, now: number): boolean {
  if (call.test) return true;
  if (isAnchor(call.kind) && (!rules || rules[`${call.kind}Minutes`] === null)) return false;
  if (call.kind === "evening" && call.date && rules && now > lastCallAt(rules, call.date, ringPolicy.ringSpan)) return false;
  return allowsCall(rules, now);
}

export function nextAnchorAt(calls: readonly ScheduledCall[], kind: AnchorKind): string | null {
  const anchor = calls.find((call) => call.kind === kind && call.date !== undefined && !call.retry);
  return anchor ? new Date(anchor.at).toISOString() : null;
}
