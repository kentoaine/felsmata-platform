import { addDays, atLocal, DEFAULT_PROFILE, localDate, planDateFor, planDayStart } from "@felsmata/rhythm";
import { z } from "zod";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** 予定の前後に空ける長さ。 */
export const EVENT_BUFFER_MS = 10 * MINUTE;
/** 1 回の着信が鳴っている長さの見込み。この間に予定が始まらないようにする。 */
export const CALL_SPAN_MS = 3 * MINUTE;
/** 朝・夜に出なかったとき、鳴らし直すまでの長さ。 */
export const RETRY_AFTER_MS = 10 * MINUTE;
const CHECKIN_NEAR_ANCHOR_MS = 45 * MINUTE;
const CHECKIN_SPACING_MS = 90 * MINUTE;
const MAX_CHECKINS = 4;
/** 合意した開始時刻から、取りかかっていなければ電話するまでの長さ。 */
export const NUDGE_AFTER_MS = 15 * MINUTE;
/** 合意した時刻のこれだけ前からの集中は、その合意どおりに始めたとみなす。 */
export const NUDGE_EARLY_START_MS = 30 * MINUTE;
/** 経験則による初期値。強さを上げても就寝・予定・着信間隔と1日3回の上限は守る。 */
export const ringPolicy = {
  unansweredNoticeLimit: 3,
  intensity: {
    proactive: { limit: 3, today: 15 * MINUTE, tight: 15 * MINUTE },
    normal: { limit: 3, today: 15 * MINUTE, tight: 20 * MINUTE },
    gentle: { limit: 1, today: 20 * MINUTE, tight: 20 * MINUTE },
  },
  spacing: 45 * MINUTE, eventBuffer: 5 * MINUTE, ringSpan: MINUTE, lowSlackDays: 1,
  eventLead: 30 * MINUTE, maxEventLead: HOUR, windDown: DEFAULT_PROFILE.windDownMinutes * MINUTE,
  expiry: 2 * MINUTE, outageHold: HOUR,
  learning: {
    bandHours: [6, 9, 12, 17, 20], history: 28 * 24 * HOUR, maxRecords: 256, minCalls: 3, lowAnswerRate: 1 / 3,
    observeAfter: 10 * MINUTE, startWindow: 30 * MINUTE,
  },
} as const;

const id = z.uuid().toLowerCase();
const epoch = z.int().min(0).max(Date.parse("9999-12-31T23:59:59.999Z"));
export const ladderInput = z.strictObject({
  intensity: z.enum(["proactive", "normal", "gentle"]).optional(),
  quietDate: z.iso.date().optional(),
  beforeEventDeviceId: id.optional(),
  plan: z.strictObject({
    date: z.iso.date(),
    blocks: z.strictObject({
      actionId: id, taskId: id, start: epoch, mustToday: z.boolean().optional(), agreed: z.boolean().optional(),
      milestone: z.strictObject({ latestDay: z.iso.date(), slackDays: z.int().nonnegative() }).optional(),
    }).array().max(200),
    outlooks: z.strictObject({
      taskId: id, todayMinutes: z.number().min(0).max(1500), dueAt: epoch, outlook: z.enum(["ok", "tight", "short", "overdue", "unknown"]),
    }).array().max(200),
  }).optional(),
});
export type LadderPlan = NonNullable<z.output<typeof ladderInput>["plan"]>;

/** 朝・夜を設定時刻からずらしてよい範囲。朝は起こさないよう前にずらさない。夜は就寝時刻を越えない。 */
const SHIFT = {
  morning: { earlier: 0, later: 3 * HOUR },
  evening: { earlier: 2 * HOUR, later: 2 * HOUR },
} as const;

export type AnchorKind = keyof typeof SHIFT;
export type WeekdayShifts = Partial<Record<number, number>>;
export interface Span { start: number; end: number }
export interface EventSpan extends Span { prepareAt?: number; coveredInMorning?: boolean }

/** アプリが送る規則。予定はタイトルを持たず、時間帯だけ。時刻はエポックミリ秒。 */
export interface CallRules {
  timeZone: string;
  morningMinutes: number | null;
  morningCallAuto?: boolean;
  wakeMinutes?: number;
  /** 日曜=1。本人が確認した差だけをスケジューラから渡す。 */
  morningShifts?: WeekdayShifts;
  eveningMinutes: number | null;
  eveningCallAuto?: boolean;
  eveningShifts?: WeekdayShifts;
  bedtimeMinutes: number;
  busy: EventSpan[];
  avoidCalls?: Span[];
  /** 声かけの候補。予定が終わる時刻で、ここにバッファを足して置く。 */
  checkinAfter: number[];
  /** 日曜から土曜の順。各曜日の起床の目安を 0 時からの分で表す。 */
  wakeMinutesByWeekday?: number[];
  place?: { label: "home" | "work" | "away"; observedAt: number };
  aiConsent?: boolean;
  ladder?: z.output<typeof ladderInput>;
  agreedPlan?: LadderPlan;
}

export type Subject =
  | { type: "before_event"; start: number; covered: boolean }
  | { type: "action"; actionId: string; taskId?: string; start?: number; dueAt: number; mustToday?: boolean; agreed?: boolean }
  | { type: "at_risk"; date: string; taskId?: string }
  | { type: "on_track"; date: string };

export interface Placed {
  at: number;
  kind: AnchorKind | "checkin" | "nudge";
  date?: string;
  subject?: Subject;
  retry?: true | "notify";
  notifyOnly?: true;
  focusDeferredFrom?: number;
  queuedFrom?: number;
}

/** 予定とその前後のバッファに、鳴っている間が少しでも重なれば空いていない。区間は始まりを含み終わりを含まない。 */
export function isFree(busy: Span[], at: number): boolean {
  return !busy.some((span) => span.start - EVENT_BUFFER_MS < at + CALL_SPAN_MS && span.end + EVENT_BUFFER_MS > at);
}

export function allowsCall(rules: Pick<CallRules, "avoidCalls"> | undefined, at: number): boolean {
  return !rules?.avoidCalls?.some((span) => span.start < at + CALL_SPAN_MS && span.end > at);
}

function occupied(rules: CallRules): Span[] {
  return rules.avoidCalls?.length ? [...rules.busy, ...rules.avoidCalls] : rules.busy;
}

function nearest(times: number[], target: number): number | undefined {
  return [...times].sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)[0];
}

/** 日付は予定を置いた現地の日。翌日の 1 時に鳴る夜も同じ曜日で扱う。 */
export function weekdayOf(date: string): number {
  return new Date(date).getUTCDay() + 1;
}

type WakeRules = Pick<CallRules, "wakeMinutesByWeekday" | "wakeMinutes">;
export type AnchorBases = WakeRules & Pick<CallRules, "eveningMinutes">;

export function wakeAt(rules: WakeRules, weekday: number): number | undefined {
  return rules.wakeMinutesByWeekday?.[weekday - 1] ?? rules.wakeMinutes;
}

export function anchorBase(rules: AnchorBases, kind: AnchorKind, weekday: number): number | undefined {
  if (kind === "evening") return rules.eveningMinutes ?? undefined;
  const wake = wakeAt(rules, weekday);
  return wake === undefined ? undefined : wake + 20;
}

function anchorTarget(rules: CallRules, kind: AnchorKind, date: string): number | null {
  const minutes = rules[`${kind}Minutes`];
  const automatic = kind === "morning" ? rules.morningCallAuto !== false : rules.eveningCallAuto === true;
  if (minutes === null || !automatic) return minutes;
  const weekday = weekdayOf(date);
  const base = anchorBase(rules, kind, weekday);
  return base === undefined ? minutes : base + (rules[`${kind}Shifts`]?.[weekday] ?? 0);
}

export function lastCallAt(rules: CallRules, date: string, span = CALL_SPAN_MS): number {
  return atLocal(date, rules.bedtimeMinutes, rules.timeZone) - span;
}

export function nextLadderTime(rules: CallRules, from: number, kind?: Placed["kind"]): number | undefined {
  const { timeZone, busy, avoidCalls = [] } = rules;
  const { ringSpan, eventBuffer, windDown } = ringPolicy;
  const blocked = [
    ...busy.map(span => ({ start: (span.prepareAt ?? span.start) - eventBuffer - ringSpan, end: span.end + eventBuffer })),
    ...avoidCalls.map(span => ({ start: span.start - CALL_SPAN_MS, end: span.end })),
  ].sort((a, b) => a.start - b.start);
  const date = localDate(from, timeZone);
  for (const day of [addDays(date, -1), date]) {
    const until = lastCallAt(rules, day, ringSpan) - (kind === "evening" ? 0 : windDown);
    if (from > until) continue;
    const wake = wakeAt(rules, weekdayOf(day)) ?? DEFAULT_PROFILE.defaultWakeMinute;
    let at = Math.max(from, atLocal(day, wake, timeZone));
    for (const span of blocked) {
      if (span.start >= at) break;
      at = Math.max(at, span.end);
    }
    if (at <= until) return at;
  }
}

/**
 * ある日の朝か夜を置く。設定時刻が空いていればそのまま、ふさがっていれば範囲の中で最も近い空きへ。
 * 空きがなければ予定の切れ目か設定時刻。本人が避けると決めた帯には置かない。
 */
export function placeAnchor(rules: CallRules, kind: AnchorKind, date: string): number | null {
  const minutes = anchorTarget(rules, kind, date);
  if (minutes === null) return null;
  const requested = atLocal(date, minutes, rules.timeZone);
  const from = requested - SHIFT[kind].earlier;
  let to = requested + SHIFT[kind].later;
  if (kind === "evening") to = Math.min(to, lastCallAt(rules, date));
  if (from > to) return null;
  const target = Math.min(requested, to);
  const inside = (at: number) => at >= from && at <= to;
  const busy = occupied(rules);
  const candidates = [target, ...busy.flatMap((span) => [span.end + EVENT_BUFFER_MS, span.start - EVENT_BUFFER_MS - CALL_SPAN_MS])];
  const free = nearest(candidates.filter((at) => inside(at) && isFree(busy, at)), target);
  if (free !== undefined) return free;
  const breaks = busy.map((span) => span.end)
    .filter((at) => inside(at) && allowsCall(rules, at) && !busy.some((other) => other.start < at && other.end > at));
  return nearest(breaks, target) ?? (allowsCall(rules, target) ? target : null);
}

/** 見直しは先送りだけ。予定の切れ目に余裕がないときは就寝までの最初の空きを探す。 */
export function reconsiderAt(rules: CallRules, date: string, from: number): number | null {
  const busy = occupied(rules);
  const until = lastCallAt(rules, date);
  const candidates = [from, ...busy.map(({ end }) => end + EVENT_BUFFER_MS)];
  return nearest(candidates.filter((at) => from <= at && at <= until && isFree(busy, at)), from) ?? null;
}

/** done の日付まで鳴らし終えたとして、now より後に来る次の朝か夜。 */
export function nextAnchor(rules: CallRules, kind: AnchorKind, now: number, done: string | undefined): Placed | null {
  if (rules[`${kind}Minutes`] === null) return null;
  const today = localDate(now, rules.timeZone);
  for (let offset = -1; offset <= 8; offset += 1) {
    const date = addDays(today, offset);
    if (done !== undefined && date <= done) continue;
    const at = placeAnchor(rules, kind, date);
    if (at !== null && at > now) return { at, kind, date };
  }
  return null;
}

/** 声かけの候補にバッファを足し、空いていて、朝夜から離れていて、間隔が空いているものだけを残す。 */
export function placeCheckins(rules: CallRules, now: number, pendingAt?: number): Placed[] {
  const busy = occupied(rules);
  const anchorsNear = (at: number) => (["morning", "evening"] as const)
    .flatMap((kind) => [-1, 0].map((offset) => placeAnchor(rules, kind, addDays(localDate(at, rules.timeZone), offset))))
    .filter((anchor): anchor is number => anchor !== null);
  const placed: Placed[] = [];
  for (const at of [...rules.checkinAfter].map((after) => after + EVENT_BUFFER_MS).sort((a, b) => a - b)) {
    const last = placed.at(-1);
    if ((at <= now && at !== pendingAt) || !isFree(busy, at) || (last && at - last.at < CHECKIN_SPACING_MS)) continue;
    if (anchorsNear(at).some((anchor) => Math.abs(anchor - at) < CHECKIN_NEAR_ANCHOR_MS)) continue;
    placed.push({ at, kind: "checkin" });
    if (placed.length === MAX_CHECKINS) break;
  }
  return placed;
}

function beforeEvents(rules: CallRules, now: number, pendingAt?: number): Placed[] {
  if (!rules.ladder) return [];
  const { eventLead, maxEventLead, eventBuffer, ringSpan } = ringPolicy;
  const calls: Placed[] = [];
  for (const { start, prepareAt, coveredInMorning } of rules.busy) {
    const at = Math.min(start - eventLead, (prepareAt ?? start) - eventBuffer - ringSpan);
    if ((at <= now && at !== pendingAt) || start - at > maxEventLead) continue;
    calls.push({ at, kind: "checkin", subject: { type: "before_event", start, covered: coveredInMorning === true } });
  }
  return calls;
}

/** 次の朝・次の夜・声かけを時刻順に。done は種類ごとに鳴らし終えた最後の日付。 */
export function planCalls(rules: CallRules, now: number, done: Partial<Record<AnchorKind, string>>, pendingAt?: number): Placed[] {
  return [nextAnchor(rules, "morning", now, done.morning), nextAnchor(rules, "evening", now, done.evening),
    ...beforeEvents(rules, now, pendingAt), ...placeCheckins(rules, now, rules.ladder ? undefined : pendingAt)]
    .filter((call): call is Placed => call !== null)
    .sort((a, b) => a.at - b.at);
}

type NudgeRules = Pick<CallRules, "timeZone" | "busy" | "avoidCalls" | "ladder">;
interface NudgeContext {
  periods?: readonly Span[];
  pending?: readonly Placed[];
  waits?: readonly { actionId: string; start: number; until: number }[];
  earlyEnd?: number;
}

export function canNudge(rules: NudgeRules, at: number, used: readonly number[]): boolean {
  if (!isFree(rules.busy, at) || !allowsCall(rules, at)) return false;
  const date = localDate(at, rules.timeZone);
  return used.filter((time) => localDate(time, rules.timeZone) === date).length < ringPolicy.intensity.normal.limit;
}

export function startedAsAgreed(start: number, started: number, until = start + NUDGE_AFTER_MS): boolean {
  return started >= start - NUDGE_EARLY_START_MS && started <= until;
}

export interface FocusSession {
  at: number;
  actionId?: string;
  plannedMinutes?: number;
  endedAt?: number;
  endOnly?: true;
}
export type FocusStart = number | FocusSession;

export function focusTime(start: FocusStart): number {
  return typeof start === "number" ? start : start.at;
}

export function focusEnd(row: FocusSession) {
  if (row.endedAt !== undefined) return row.endedAt;
  if (row.plannedMinutes !== undefined) return row.at + row.plannedMinutes * MINUTE;
}

export function afterFocus(at: number, periods: readonly Span[], delay = 0): number {
  for (const { start, end } of periods) {
    if (start <= at) at = Math.max(at, end + delay);
  }
  return at;
}

export function focusReminder(at: number, periods: readonly Span[], delay: number, mustDueAt?: number) {
  const after = afterFocus(at, periods, delay);
  const notify = mustDueAt !== undefined && at < mustDueAt && after >= mustDueAt;
  return { at: notify ? at : after, notify };
}

export function deferForFocus(
  from: number, periods: readonly Span[], delay: number,
  { now, pending, mustDueAt }: { now: number; pending?: Placed; mustDueAt?: number },
) {
  const earliest = pending?.focusDeferredFrom === from ? Math.max(from, Math.min(pending.at, now)) : from;
  const { at } = focusReminder(earliest, periods, delay, mustDueAt);
  return { at, focusDeferredFrom: at > from ? from : undefined };
}

export function plannedStarts(plan: LadderPlan, focus: readonly FocusStart[], zone: string, usedTimes?: ReadonlySet<number>) {
  const seen = new Set<string>();
  const first = [...plan.blocks].sort((a, b) => a.start - b.start).filter(({ actionId, start }) =>
    !seen.has(actionId) && planDateFor(new Date(start).toISOString(), zone) === plan.date && seen.add(actionId));
  const times = first.map(block => block.start);
  const byAction = new Map<string, number>();
  const byTime = new Map<number, number>();
  for (const entry of focus) {
    const time = focusTime(entry);
    if (typeof entry !== "number" && entry.actionId) {
      if (seen.has(entry.actionId)) {
        if (planDateFor(new Date(time).toISOString(), zone) === plan.date) {
          byAction.set(entry.actionId, Math.max(time, byAction.get(entry.actionId) ?? time));
        }
        continue;
      }
      if (focusEnd(entry) !== undefined) continue;
    }
    if (usedTimes?.has(time)) continue;
    const start = nearest(times, time);
    if (start !== undefined && startedAsAgreed(start, time, start + ringPolicy.learning.startWindow)) byTime.set(start, time);
  }
  return first.map(block => ({ ...block, startedAt: byAction.get(block.actionId) ?? byTime.get(block.start) }));
}

export function isAtRisk({ outlook }: LadderPlan["outlooks"][number]): boolean {
  return outlook === "short" || outlook === "overdue";
}

function reminderFor(
  block: LadderPlan["blocks"][number], plan: LadderPlan, timeZone: string, intensity: keyof typeof ringPolicy.intensity,
) {
  if (block.agreed) {
    return { delay: ringPolicy.intensity[intensity].today, dueAt: planDayStart(addDays(plan.date, 1), timeZone) };
  }
  const row = plan.outlooks.find(item => item.taskId === block.taskId);
  if (!row || !row.todayMinutes || row.dueAt <= block.start || row.outlook === "unknown") return;
  const { milestone } = block;
  const today = block.mustToday || planDateFor(new Date(row.dueAt).toISOString(), timeZone) === plan.date
    || (milestone !== undefined && milestone.latestDay <= plan.date);
  const tight = milestone ? milestone.slackDays <= ringPolicy.lowSlackDays : row.outlook === "tight";
  if (today || tight || isAtRisk(row)) {
    return { delay: ringPolicy.intensity[intensity][today ? "today" : "tight"], dueAt: row.dueAt };
  }
}

export function reminderDelay(rules: NudgeRules, subject: Extract<Subject, { type: "action" | "at_risk" }>) {
  const { plan, intensity = "normal" } = rules.ladder ?? {};
  if (subject.type === "action" && plan) {
    const block = plannedStarts(plan, [], rules.timeZone).find(row => row.actionId === subject.actionId);
    const impact = block && reminderFor(block, plan, rules.timeZone, intensity);
    if (impact) return impact.delay;
  }
  return ringPolicy.intensity[intensity].tight;
}

export function placeNudges(
  rules: NudgeRules, agreed: readonly number[], focusStarts: readonly number[], now: number, sent: readonly number[] = [],
  { periods = [], pending = [], waits = [], earlyEnd }: NudgeContext = {},
): Placed[] {
  const placed: Placed[] = [];
  if (rules.ladder) {
    const { plan, intensity = "normal" } = rules.ladder;
    if (!plan || plan.date !== planDateFor(new Date(now).toISOString(), rules.timeZone)) return [];
    for (const block of plannedStarts(plan, focusStarts, rules.timeZone)) {
      const { actionId, start } = block;
      if (block.startedAt !== undefined) continue;
      if (block.agreed && !agreed.some(at => Math.abs(at - start) <= MINUTE)) continue;
      const impact = reminderFor(block, plan, rules.timeZone, intensity);
      if (!impact) continue;
      const earlier = pending.find(call => call.date === plan.date && call.subject?.type === "action" && call.subject.actionId === actionId);
      const { delay, dueAt } = impact;
      const target = start + delay;
      const deferred = earlier?.notifyOnly && target <= now ? earlier : undefined;
      const wait = waits.find(row => row.actionId === actionId && row.start === start);
      const planned = deferred?.focusDeferredFrom ?? deferred?.at ?? target;
      const from = wait ? Math.max(planned, wait.until) : planned;
      const timing = deferForFocus(from, periods, delay, { now, pending: earlier, mustDueAt: block.mustToday || block.agreed ? dueAt : undefined });
      if (timing.at >= dueAt) continue;
      const pendingNudge = timing.at === earlier?.at || from === earlier?.focusDeferredFrom;
      const releasedEarly = earlyEnd !== undefined && timing.at === earlyEnd + delay;
      if (timing.at <= now && !pendingNudge && !releasedEarly) continue;
      placed.push({ ...timing, kind: "nudge", date: plan.date, notifyOnly: deferred?.notifyOnly, queuedFrom: deferred?.queuedFrom,
        subject: { type: "action", actionId, taskId: block.taskId, start, dueAt, mustToday: block.mustToday, agreed: block.agreed } });
    }
    return placed;
  }
  const used = [...sent];
  for (const start of [...new Set(agreed)].sort((a, b) => a - b)) {
    const at = start + NUDGE_AFTER_MS;
    if (at <= now && !pending.some(call => call.kind === "nudge" && !call.subject && call.at === at)) continue;
    if (focusStarts.some((started) => startedAsAgreed(start, started))) continue;
    if (!canNudge(rules, at, used)) continue;
    used.push(at);
    placed.push({ at, kind: "nudge" });
  }
  return placed;
}

/** 鳴らし直しも予定を避ける。避けられないときは鳴らし直さない。 */
export function retryAfter(rules: CallRules | undefined, rangAt: number, eveningDate?: string): number | null {
  const at = rangAt + RETRY_AFTER_MS;
  return !rules || canRetry(rules, at, eveningDate) ? at : null;
}

export function canRetry(rules: CallRules, at: number, eveningDate?: string): boolean {
  return (!eveningDate || at <= lastCallAt(rules, eveningDate)) && isFree(occupied(rules), at);
}
