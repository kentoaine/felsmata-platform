import { atLocal, localDate, localMinuteOfDay, planDateFor } from "@felsmata/rhythm";
import { z } from "zod";
import {
  afterFocus, allowsCall, focusEnd, focusReminder, focusTime, isAtRisk, nextLadderTime, plannedStarts, reminderDelay, ringPolicy, wakeAt, weekdayOf,
  type AnchorKind, type CallRules, type FocusStart, type LadderPlan, type Placed,
} from "./call-rules";
import type { Env } from "../../env";
import { askChoice, rateBand } from "../../ai/jev";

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
export type RingChoice = RingDecision | { notifyAt: number };

export const nextStep = {
  too_big: "split", wrong_place: "suggest_place", unclear: "rephrase", low_capacity: "redistribute", interrupted: "keep",
} as const;

export interface StartRecord {
  actionId: string;
  at: number;
  started: boolean;
  startedAt?: number;
  focusUntil?: number;
  consultedStart?: number;
  wait?: { start: number; until: number };
  declined?: true;
  declinedAt?: number;
  taskId?: string;
  reason?: keyof typeof nextStep;
}

export interface ContactRecord {
  key: string;
  callId: string;
  at: number;
  kind: Placed["kind"];
  mode: "ring" | "notify";
  state: "sending" | "accepted" | "uncertain" | "failed";
  response?: "answered" | "declined" | "missed";
  answeredAt?: number;
  place?: NonNullable<CallRules["place"]>["label"];
}

export type RingResponse = NonNullable<ContactRecord["response"]>;
export type NotStarted = Pick<StartRecord, "actionId" | "reason" | "declinedAt"> & { until?: number };

export function recentStarts(starts: StartRecord[], now: number) {
  const { history, maxRecords } = ringPolicy.learning;
  return starts.filter(item => item.at > now - history).slice(-maxRecords);
}

export function startFor(starts: StartRecord[], actionId: string, date: string, zone: string) {
  return starts.find(row => row.actionId === actionId && planDateFor(new Date(row.at).toISOString(), zone) === date);
}

export function observeStarts(
  plan: LadderPlan, starts: StartRecord[], focus: FocusStart[], now: number, zone: string,
) {
  const used = new Set(starts.flatMap(item => item.startedAt ?? []));
  for (const { actionId, taskId, start, startedAt } of plannedStarts(plan, focus, zone, used)) {
    if (startedAt === undefined && now < start + ringPolicy.learning.observeAfter) continue;
    const existing = startFor(starts, actionId, plan.date, zone);
    const entry = existing ?? { actionId, at: start, started: false };
    if (startedAt !== undefined && (entry.startedAt === undefined || startedAt > entry.startedAt)) {
      entry.started = true;
      entry.startedAt = startedAt;
      delete entry.focusUntil;
      const missingMinutes = focus.some(row => typeof row !== "number" && row.actionId === actionId
        && row.at === startedAt && focusEnd(row) === undefined);
      if (missingMinutes && !plan.blocks.some(row => row.taskId === taskId && row.actionId !== actionId)) {
        const minutes = plan.outlooks.find(row => row.taskId === taskId)?.todayMinutes;
        if (minutes) entry.focusUntil = startedAt + minutes * MINUTE;
      }
    }
    if (!existing) starts.push(entry);
  }
  return recentStarts(starts, now);
}

export function focusPeriods(starts: StartRecord[], focus: FocusStart[]) {
  const periods = [];
  for (const { actionId, startedAt, focusUntil } of starts) {
    if (startedAt === undefined || focusUntil === undefined) continue;
    if (focus.some(row => typeof row !== "number" && row.actionId === actionId && row.at === startedAt
      && focusEnd(row) !== undefined)) continue;
    periods.push({ start: startedAt, end: focusUntil });
  }
  for (const row of focus) {
    if (typeof row === "number") continue;
    const end = focusEnd(row);
    if (end !== undefined) periods.push({ start: row.at, end });
  }
  return periods.sort((a, b) => a.start - b.start);
}

function actionKey(actionId: string, date?: string) {
  return date ? `action:${date}:${actionId}` : `action:${actionId}`;
}

export function subjectKey({ kind, subject, at, date }: Placed, planDate = date): string {
  if (!subject) return `${kind}:${date ?? String(at)}`;
  switch (subject.type) {
    case "action": return actionKey(subject.actionId, planDate);
    case "before_event": return `event:${String(subject.start)}`;
    default: return `${subject.type}:${subject.date}`;
  }
}

export function handled(rules: CallRules, call: Placed, contacts: ContactRecord[], starts: StartRecord[], now = call.at): boolean {
  const subject = call.subject;
  const plan = rules.ladder?.plan;
  const date = call.date ?? plan?.date;
  if (subject?.type === "action" && date) {
    const record = startFor(starts, subject.actionId, date, rules.timeZone);
    if (record?.started || record?.declined) return true;
    if (record?.consultedStart !== undefined && record.consultedStart === subject.start) return true;
    if (record?.wait && record.wait.start === subject.start && now < record.wait.until) return true;
  }
  const key = subjectKey(call, date);
  return contacts.some(item => {
    if (item.state === "failed") return false;
    if ((call.retry === "notify" || call.notifyOnly) && item.mode === "ring" && item.state === "uncertain") return false;
    return item.key === key || (subject?.type === "action" && item.key === actionKey(subject.actionId)
      && planDateFor(new Date(item.at).toISOString(), rules.timeZone) === date);
  });
}

export function planNotice(
  previous: LadderPlan | undefined, plan: LadderPlan, now: number, intensity: keyof typeof ringPolicy.intensity = "normal",
): Placed | undefined {
  const { date, outlooks } = plan;
  if (previous?.date !== date) return;
  if (outlooks.length && outlooks.every(row => row.outlook === "ok") && previous.outlooks.some(isAtRisk)) {
    return { kind: "checkin", at: now, subject: { type: "on_track", date } };
  }
  const risks = outlooks.filter(isAtRisk);
  if (risks.length) {
    const taskId = risks.length === 1 ? risks[0]?.taskId : undefined;
    return { kind: "checkin", at: now + ringPolicy.intensity[intensity].tight, subject: { type: "at_risk", date, taskId } };
  }
}

export function supportsShortCalls(ladder: CallRules["ladder"], voipDeviceId?: string): boolean {
  return !!voipDeviceId && voipDeviceId === ladder?.beforeEventDeviceId;
}

function band(at: number, zone: string): number {
  const hour = localMinuteOfDay(at, zone) / 60;
  const boundaries = ringPolicy.learning.bandHours;
  const index = boundaries.findIndex(limit => hour < limit);
  return Math.max(0, index);
}

function missed(contact: ContactRecord, now: number): boolean {
  return contact.response !== "answered" && (contact.response !== undefined || contact.at + ringPolicy.ringSpan <= now);
}

export function freshPlace(rules: CallRules | undefined, now: number) {
  const place = rules?.aiConsent && rules.place;
  if (place && place.observedAt <= now && now - place.observedAt <= 60 * MINUTE) return place.label;
}

function callResponses(contacts: ContactRecord[], now: number) {
  const calls = contacts.filter(item => item.mode === "ring" && item.state === "accepted"
    && item.at <= now && item.at > now - ringPolicy.learning.history);
  return {
    answered: calls.filter(item => item.response === "answered").length,
    missed: calls.filter(item => missed(item, now)).length,
  };
}

function lowResponse({ answered, missed }: ReturnType<typeof callResponses>) {
  const total = answered + missed;
  return total >= ringPolicy.learning.minCalls && answered / total <= ringPolicy.learning.lowAnswerRate;
}

export function responseCounts(contacts: ContactRecord[], starts: StartRecord[], now: number, zone: string) {
  const current = band(now, zone);
  const sameBand = ({ at }: { at: number }) => band(at, zone) === current;
  const actions = starts.filter(item => item.at <= now && item.at > now - ringPolicy.learning.history && sameBand(item));
  return {
    ...callResponses(contacts.filter(sameBand), now),
    started: actions.filter(item => item.started).length,
    notStarted: actions.filter(item => !item.started).length,
  };
}

function declinedRisk(rules: CallRules, starts: StartRecord[], date: string, taskId?: string) {
  return starts.some(row => {
    if (!row.declined || !row.taskId || planDateFor(new Date(row.at).toISOString(), rules.timeZone) !== date) return false;
    if (taskId) return row.taskId === taskId;
    return rules.ladder?.plan?.outlooks.some(item => item.taskId === row.taskId && isAtRisk(item));
  });
}

function reserveForToday(rules: CallRules, date: string, today: ContactRecord[], starts: StartRecord[], now: number) {
  const plan = rules.ladder?.plan;
  if (!plan || plan.date !== date) return false;
  const required = plan.blocks.filter(block => block.mustToday);
  const prompted = new Set(today.map(row => row.key));
  if (required.some(({ actionId }) => prompted.has(actionKey(actionId, date)) || prompted.has(actionKey(actionId)))) return false;
  return required.some(block => {
    const record = startFor(starts, block.actionId, date, rules.timeZone);
    if (record?.started || record?.declined) return false;
    const row = plan.outlooks.find(item => item.taskId === block.taskId);
    return row && row.todayMinutes > 0 && row.dueAt > now;
  });
}

export function requiredNotice(subject: Placed["subject"], plan?: LadderPlan) {
  if (subject?.type === "at_risk") return true;
  return subject?.type === "action"
    && (subject.agreed === true || (subject.mustToday ?? plan?.blocks.some(row => row.actionId === subject.actionId && row.mustToday) ?? false));
}

function notification(
  subject: Placed["subject"], plan: LadderPlan | undefined, today: ContactRecord[], starts: StartRecord[], now: number,
  focus: FocusStart[],
): RingChoice {
  if (!subject || subject.type === "on_track") return "notify";
  const notices = today.filter(item => item.mode === "notify" &&
    (item.key.startsWith("action:") || item.key.startsWith("event:") || item.key.startsWith("at_risk:")));
  const required = requiredNotice(subject, plan);
  const notifyAt = Math.max(...notices.map(item => item.at)) + ringPolicy.spacing;
  if (notifyAt > now) return required ? { notifyAt } : "skip";
  if (required) return "notify";
  const since = notices.filter(item => item.state === "accepted").at(-ringPolicy.unansweredNoticeLimit)?.at;
  if (since === undefined) return "notify";
  const reacted = (at?: number) => at !== undefined && since <= at && at <= now;
  if (focus.some(row => reacted(focusTime(row))) || starts.some(row => reacted(row.startedAt) || reacted(row.declinedAt))
    || today.some(row => row.response === "answered" && reacted(row.answeredAt ?? row.at))) return "notify";
  return "skip";
}

function todaysContacts(contacts: ContactRecord[], date: string, timeZone: string) {
  return contacts.filter(item => item.state !== "failed" && planDateFor(new Date(item.at).toISOString(), timeZone) === date);
}

export function actionNotification(
  rules: CallRules, call: Placed, contacts: ContactRecord[], starts: StartRecord[], now: number, focus: FocusStart[],
): RingChoice {
  if (nextLadderTime(rules, now, call.kind) !== now || handled(rules, call, contacts, starts, now)) return "skip";
  const date = planDateFor(new Date(now).toISOString(), rules.timeZone);
  return notification(call.subject, rules.ladder?.plan, todaysContacts(contacts, date, rules.timeZone), starts, now, focus);
}

interface RingContext {
  quietPlanDate?: string;
  notifyOnly?: boolean;
  focus?: FocusStart[];
}

export function decideRing(
  rules: CallRules, call: Placed, contacts: ContactRecord[], starts: StartRecord[], now: number, voipDeviceId?: string,
  { quietPlanDate, notifyOnly, focus = [] }: RingContext = {},
): RingChoice {
  const { ladder, timeZone } = rules;
  const { subject, kind } = call;
  const place = freshPlace(rules, now);
  const lowAtPlace = place && lowResponse(callResponses(contacts.filter(item => item.place === place), now));
  const date = localDate(now, timeZone);
  const planDate = planDateFor(new Date(now).toISOString(), timeZone);
  const quiet = [quietPlanDate, ladder?.quietDate].some(day => day === planDate || day === date)
    || starts.some(({ declinedAt }) => declinedAt !== undefined && declinedAt <= now && now < declinedAt + ringPolicy.spacing);
  if (!ladder) {
    if (subject || !allowsCall(rules, now)) return "skip";
    return quiet || lowAtPlace ? "notify" : "ring";
  }
  if (nextLadderTime(rules, now, kind) !== now) return "skip";
  if (handled(rules, call, contacts, starts, now)) return "skip";
  if (subject?.type === "at_risk" && call.notifyOnly) {
    const plan = ladder.plan;
    const needed = plan?.outlooks.some(row => isAtRisk(row) && row.dueAt > now && row.todayMinutes > 0
      && !plan.blocks.some(block => block.taskId === row.taskId && startFor(starts, block.actionId, plan.date, timeZone)?.started));
    if (!needed) return "skip";
  }
  const periods = focusPeriods(starts, focus);
  const today = todaysContacts(contacts, planDate, timeZone);
  const notify = () => notification(subject, ladder.plan, today, starts, now, focus);
  if (periods.length && (subject?.type === "action" || subject?.type === "at_risk")) {
    const deadline = subject.type === "action" && requiredNotice(subject, ladder.plan) ? subject.dueAt : undefined;
    const next = focusReminder(now, periods, reminderDelay(rules, subject), deadline);
    if (next.notify) return notify();
    if (next.at > now) return "skip";
  }
  if (quiet || notifyOnly || lowAtPlace || subject?.type === "on_track") return notify();
  if (subject?.type === "at_risk" && declinedRisk(rules, starts, subject.date, subject.taskId)) return notify();
  if (subject?.type === "before_event"
    && (afterFocus(now, periods) > now || subject.covered || !supportsShortCalls(ladder, voipDeviceId))) return notify();
  const calls = today.filter(item => item.mode === "ring");
  if (calls.some(item => item.state !== "accepted" || now - item.at < ringPolicy.spacing || missed(item, now))) return notify();
  const limit = ringPolicy.intensity[ladder.intensity ?? "normal"].limit;
  if (kind !== "morning" && kind !== "evening") {
    const remaining = limit - calls.filter(item => item.kind !== "morning" && item.kind !== "evening").length;
    if (remaining <= 0) return notify();
    if (remaining === 1 && subject?.type === "before_event" && reserveForToday(rules, planDate, today, starts, now)) return notify();
  }
  return lowResponse(responseCounts(contacts, starts, now, timeZone)) ? notify() : "ring";
}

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
      place_freshness: !place ? "unknown" : freshPlace(rules, now) ? "fresh" : "stale",
      until_next_event: eventDistance(rules, now),
      recent_answer_rate: answers.length ? rateBand(answers.filter(Boolean).length / answers.length) : "unknown",
      last_missed_reason: reason === "sleeping" ? "not_awake" : reason ?? "none",
      missed_streak: answers.at(-1) !== false ? "0" : answers.at(-2) === false ? "2+" : "1",
    };
  });
}
