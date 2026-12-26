import { DurableObject } from "cloudflare:workers";
import { planDateFor } from "@felsmata/rhythm";
import { z } from "zod";
import { deliverBackgroundPush, deliverCallAlert, deliverVoipPush, type ApnsEnvironment, type Delivery, type PushDevice, type PushResult } from "./apns";
import {
  allowsCall, canNudge, canRetry, deferForFocus, focusEnd, focusReminder, focusTime, isAtRisk, ladderInput, lastCallAt, nextLadderTime, placeAnchor,
  placeNudges, planCalls, plannedStarts, reconsiderAt, reminderDelay, RETRY_AFTER_MS, retryAfter, ringPolicy, weekdayOf,
  type AnchorKind, type CallRules, type FocusSession, type FocusStart, type Placed,
} from "./call-rules";
import type { Env } from "./env";
import type { CallKind } from "./models";
import {
  chooseRing, decideRing, focusPeriods, handled, nextStep, observeStarts, planNotice, recentStarts, requiredNotice, startFor, subjectKey, supportsShortCalls,
  type ContactRecord, type NotStarted, type RingChoice, type RingDecision, type RingResponse, type StartRecord,
} from "./ring-decision";
import { confirmMissed, settleAnswer, slotFor, type MissedCall, type MissedRule, type RingHistory } from "./ring-history";
import { logUpstreamStatus } from "./upstream-log";

const MAX_RING_RECORDS = 10;
const LATE_LIMIT_MS = 10 * 60_000;
const BUSY_KEPT_MS = 86_400_000;
const NUDGE_HISTORY_MS = 48 * 60 * 60_000;
const SYNC_LEAD_MS = 25 * 60_000;
const RECONSIDER_MS = 30 * 60_000;
/** 計画日は夏時間の切り替えでも 25 時間まで。静かな日を頼んだ通話は 2 日ぶん覚えれば、同じ計画日の送り直しを見分けられる。 */
const QUIET_REQUEST_KEPT_MS = 2 * 86_400_000;
const devices = {
  voip: { token: "voipToken", environment: "voipEnvironment", registeredAt: "deviceRegisteredAt", id: "voipDeviceId" },
  push: { token: "pushToken", environment: "pushEnvironment", registeredAt: "pushRegisteredAt" },
};
type Channel = keyof typeof devices;

function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const instant = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value));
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

type RingKind = Placed["kind"];

interface Stored extends Placed {
  generation?: number;
  /** 本人が「試しに鳴らす」で入れた着信。アプリが規則を送り直しても残す。 */
  test?: true;
  reconsiderFrom?: number;
}

/** 直近に鳴らそうとした結果。端末のトークンや鍵は含めない。 */
export interface RingRecord {
  at: string;
  kind: RingKind;
  test: boolean;
  outcome: "sent" | "failed" | "no_device" | "skipped";
  decision?: RingDecision;
  decisionSource?: "jev" | "default";
  status: number | null;
  reason: string | null;
}

export interface RingStatus {
  device: boolean;
  deviceRegisteredAt: string | null;
  deviceEnvironment: ApnsEnvironment | null;
  next: { at: string; kind: RingKind; test: boolean } | null;
  morning: string | null;
  evening: string | null;
  last: RingRecord | null;
  rings: RingRecord[];
}

type Contact = { until: number; updatedAt: number };
type RingSetting = { enabled: boolean; updatedAt: number };

type Done = Partial<Record<AnchorKind, string>>;
type QuietRequest = { callId: string; startedAt: number };
type Sync = { at: number; kind: AnchorKind; date: string };

const priority = ["test", "mustToday", "at_risk", "anchor", "before_event", "action", "checkin", "on_track"] as const;

function order({ subject, test, kind }: Stored) {
  if (test) return priority.indexOf("test");
  if (subject?.type === "action" && subject.mustToday) return priority.indexOf("mustToday");
  if (isAnchor(kind)) return priority.indexOf("anchor");
  return priority.indexOf(subject?.type ?? "checkin");
}

function queuedFrom(call: Stored) {
  return call.queuedFrom ?? call.focusDeferredFrom ?? call.at;
}

export function upcoming(calls: Stored[], now: number): Stored[] {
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

type Decision = Required<Pick<RingRecord, "decision" | "decisionSource">>;

export function ringRecord(call: Stored, now: number, result: PushResult | null, decision?: Decision): RingRecord {
  const base = { at: new Date(now).toISOString(), kind: call.kind, test: call.test === true, ...decision };
  if (decision?.decision === "skip") return { ...base, outcome: "skipped", status: null, reason: null };
  if (!result) return { ...base, outcome: "no_device", status: null, reason: null };
  if (result.ok) return { ...base, outcome: "sent", status: 200, reason: null };
  return { ...base, outcome: "failed", status: result.status, reason: result.reason };
}

function isAnchor(kind: RingKind): kind is AnchorKind {
  return kind === "morning" || kind === "evening";
}

function sameCall(a: Stored, b: Stored) {
  return a.at === b.at && a.kind === b.kind && a.date === b.date && a.test === b.test && a.retry === b.retry
    && subjectKey(a) === subjectKey(b);
}

function deferLadder(rules: CallRules, waiting: Stored[], from: number, now: number, notifyOnly: boolean): Stored[] {
  const at = nextLadderTime(rules, from);
  if (at === undefined || at <= now) return [];
  const date = planDateFor(new Date(at).toISOString(), rules.timeZone);
  const deferred: Stored[] = [];
  for (const call of waiting) {
    if (call.test) continue;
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

function canSend(call: Stored, rules: CallRules | undefined, now: number): boolean {
  if (call.test) return true;
  if (isAnchor(call.kind) && (!rules || rules[`${call.kind}Minutes`] === null)) return false;
  if (call.kind === "evening" && call.date && rules && now > lastCallAt(rules, call.date, ringPolicy.ringSpan)) return false;
  return allowsCall(rules, now);
}

function isSentNudge(record: RingRecord): boolean {
  return record.kind === "nudge" && !record.test && record.outcome === "sent" && record.decision !== "notify";
}

function shouldRetry(result: PushResult | null): boolean {
  if (!result) return false;
  if (result.ok) return true;
  return !result.unregistered && (
    (result.status === 0 && result.reason === "NetworkError")
    || result.status === 429
    || result.status >= 500
  );
}

function shouldHold(result: PushResult | null): boolean {
  return !!result && !result.ok && (shouldRetry(result) || result.status === 403
    || result.reason === "MissingApnsKey" || result.reason === "InvalidSigningKey");
}

/** voipEnvironment を持たない古い登録は production のトークン。 */
function environmentOf(registration: Map<string, unknown>, channel: Channel): ApnsEnvironment {
  return registration.get(devices[channel].environment) === "sandbox" ? "sandbox" : "production";
}

function nextAnchorAt(calls: Stored[], kind: AnchorKind): string | null {
  const anchor = calls.find((call) => call.kind === kind && call.date !== undefined && !call.retry);
  return anchor ? new Date(anchor.at).toISOString() : null;
}

export function schedulerFor(env: Pick<Env, "CALL_SCHEDULER">, userId: string): DurableObjectStub<CallScheduler> {
  return env.CALL_SCHEDULER.get(env.CALL_SCHEDULER.idFromName(userId));
}

/**
 * 利用者ごとに 1 つ。アプリから受け取った規則（朝夜の時刻・予定の時間帯・声かけの候補）と端末のトークンを持つ。
 */
export class CallScheduler extends DurableObject<Env> {
  private handling?: Promise<void>;
  private legacyInFlight?: Stored;
  private sending?: string;

  async setDevice(token: string, environment: ApnsEnvironment, channel: Channel = "voip", deviceId?: string): Promise<void> {
    const keys = devices[channel];
    await this.ctx.storage.put({
      [keys.token]: token, [keys.environment]: environment, [keys.registeredAt]: new Date().toISOString(),
      ...(channel === "voip" ? { [devices.voip.id]: deviceId ?? null } : {}),
    });
    if (channel === "push") await this.arm(await this.stored());
  }

  async removeDevice(token: string, channel: Channel = "voip"): Promise<void> {
    const keys = devices[channel];
    await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<string>(keys.token);
      if (current?.toLowerCase() === token.toLowerCase()) await txn.delete(Object.values(keys));
    });
    if (channel === "push") await this.arm(await this.stored());
  }

  async setRules(
    input: z.output<typeof callRulesInput> & Pick<CallRules, "morningCallAuto" | "eveningCallAuto" | "wakeMinutes">
      & { ringForCalls?: boolean; ringUpdatedAt?: number },
    consentedAt?: number,
  ): Promise<void> {
    const now = Date.now();
    const { ringForCalls, ringUpdatedAt, ...schedule } = input;
    await this.saveRingSetting(ringForCalls === true, ringUpdatedAt ?? 0);
    const rules: CallRules = {
      ...schedule,
      busy: input.busy.filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
      avoidCalls: (input.avoidCalls ?? []).filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
    };
    if (rules.aiConsent) {
      const revokedAt = await this.ctx.storage.get<number>("aiRevokedAt");
      if (revokedAt !== undefined && !(consentedAt !== undefined && consentedAt > revokedAt)) rules.aiConsent = false;
    }
    if (!rules.aiConsent) delete rules.place;
    const previous = await this.ctx.storage.get<CallRules>("rules");
    const plan = rules.ladder?.plan;
    const notice = plan && plan.date === planDateFor(new Date(now).toISOString(), rules.timeZone)
      ? planNotice(previous?.ladder?.plan, plan, now, rules.ladder?.intensity) : undefined;
    await this.ctx.storage.put("rules", rules);
    const kept = await this.kept(now);
    if (notice && !kept.some(call => subjectKey(call) === subjectKey(notice))) kept.unshift(notice);
    await this.replan(kept, now);
  }

  private async saveRingSetting(enabled: boolean, updatedAt: number): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const current = await txn.get<RingSetting>("ringSetting");
      if (current && (current.updatedAt > updatedAt || (current.updatedAt === updatedAt && !current.enabled && enabled))) return;
      await txn.put("ringSetting", { enabled, updatedAt });
    });
  }

  async setRingForCalls(enabled: boolean, updatedAt: number): Promise<void> {
    await this.saveRingSetting(enabled, updatedAt);
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  /**
   * 通話で頼まれた静かな日を置く。日付は本人の時間帯の計画日。
   * 同じ通話からは一度しか置かないので、終了の送り直しで、本人が再開した日を静かに戻さない。
   */
  async quietFromCall(callId: string, startedAt: number): Promise<void> {
    const now = Date.now();
    await this.ctx.storage.transaction(async txn => {
      const zone = (await txn.get<CallRules>("rules"))?.timeZone ?? this.env.TIME_ZONE;
      const date = planDateFor(new Date(now).toISOString(), zone);
      if (planDateFor(new Date(startedAt).toISOString(), zone) !== date) return;
      const asked = (await txn.get<QuietRequest[]>("quietRequests") ?? []).filter(row => row.startedAt > now - QUIET_REQUEST_KEPT_MS);
      if (asked.some(row => row.callId === callId)) return;
      await txn.put({ quietPlanDate: date, quietRequests: [...asked, { callId, startedAt }] });
    });
  }

  /** いまも静かな日なら、その日付。通話を始めた計画日と違えば返さない。 */
  async quietDay(startedAt: number): Promise<string | undefined> {
    const [rules, date] = await Promise.all([this.ctx.storage.get<CallRules>("rules"), this.ctx.storage.get<string>("quietPlanDate")]);
    const zone = rules?.timeZone ?? this.env.TIME_ZONE;
    const day = (at: number) => planDateFor(new Date(at).toISOString(), zone);
    return date === day(Date.now()) && date === day(startedAt) ? date : undefined;
  }

  async resumeCalls(): Promise<void> {
    await this.ctx.storage.delete("quietPlanDate");
  }

  async setQuestion(until: number, updatedAt: number): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const current = await txn.get<Contact>("contact");
      if (current && (current.updatedAt > updatedAt || (current.updatedAt === updatedAt && current.until === 0))) return;
      await txn.put("contact", { until, updatedAt });
    });
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  private async permission() {
    const [permission, contact] = await Promise.all([
      this.ctx.storage.get<RingSetting>("ringSetting"), this.ctx.storage.get<Contact>("contact"),
    ]);
    const enabled = permission?.enabled === true;
    return { enabled, until: enabled && contact && contact.until > Date.now() ? contact.until : 0 };
  }

  private async permitted(calls: Stored[]) {
    const { enabled, until } = await this.permission();
    return calls.filter(call => call.test || (enabled && (call.subject || call.at < until)));
  }

  /** 通話で合意した開始時刻（エポックミリ秒）。DB の planned_at を API が読んで渡す。 */
  async setAgreed(starts: number[]): Promise<void> {
    await this.ctx.storage.put("agreed", starts);
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  /** 集中を始めた。合意した時刻の電話のうち、これで始めたことになるものを置かない。 */
  async focusStarted(at: number, actionId?: string, plannedMinutes?: number): Promise<void> {
    await this.recordFocus({ at, actionId, plannedMinutes });
  }

  async focusEnded(at: number, actionId: string | undefined, endedAt: number): Promise<void> {
    await this.recordFocus({ at, actionId, endedAt });
  }

  private async recordFocus(update: FocusSession) {
    const now = Date.now();
    const changed = await this.ctx.storage.transaction(async txn => {
      const starts = await txn.get<FocusStart[]>("focusStarts") ?? [];
      const sessions = starts.map((row): FocusSession => typeof row === "number" ? { at: row } : row);
      const sameTime = sessions.filter(row => row.at === update.at);
      const session = sameTime.find(row => row.actionId === update.actionId)
        ?? (sameTime.length === 1 && (!update.actionId || !sameTime[0]?.actionId) ? sameTime[0] : undefined);
      const merged: FocusSession = {
        at: update.at,
        actionId: update.actionId ?? session?.actionId,
        plannedMinutes: update.plannedMinutes ?? session?.plannedMinutes,
        endedAt: update.endedAt ?? session?.endedAt,
        endOnly: update.endedAt !== undefined && (!session || session.endOnly) ? true : undefined,
      };
      if (session && session.actionId === merged.actionId && session.plannedMinutes === merged.plannedMinutes
        && session.endedAt === merged.endedAt && session.endOnly === merged.endOnly) return;
      const recent = sessions.filter(row => row.at > now - BUSY_KEPT_MS
        && !(session && row.at === session.at && row.actionId === session.actionId));
      await txn.put("focusStarts", [...recent, merged]);
      const until = session && focusEnd(session);
      return { earlyEnd: update.endedAt !== undefined && until !== undefined && update.endedAt < until ? update.endedAt : undefined };
    });
    if (!changed) return;
    if (update.endedAt !== undefined && !(await this.ctx.storage.get<CallRules>("rules"))?.ladder) return;
    await this.replan(await this.kept(now), now, changed);
  }

  async notStarted({ actionId, reason, ...input }: NotStarted) {
    const now = Date.now();
    const declinedAt = input.declinedAt ?? now;
    const result = await this.ctx.storage.transaction(async txn => {
      const rules = await txn.get<CallRules>("rules");
      if (!rules) return;
      const date = planDateFor(new Date(declinedAt).toISOString(), rules.timeZone);
      const plan = rules.ladder?.plan;
      const block = plan?.date === date ? plannedStarts(plan, [], rules.timeZone).find(row => row.actionId === actionId) : undefined;
      const starts = await txn.get<StartRecord[]>("starts") ?? [];
      let entry = startFor(starts, actionId, date, rules.timeZone);
      if (!entry && block) {
        entry = { actionId, at: block.start, started: false };
        starts.push(entry);
      }
      if (!entry || (!block && !entry.declined)) return;
      const first = !entry.declined;
      if (first || (reason && !entry.reason)) {
        entry.declined = true;
        if (first) {
          entry.declinedAt = declinedAt;
          entry.taskId = block?.taskId;
        }
        if (reason) entry.reason = reason;
        await txn.put("starts", recentStarts(starts, now));
      }
      return { first, next: reason ? nextStep[entry.reason ?? reason] : "keep" } as const;
    });
    if (result?.first) await this.replan(await this.kept(now), now);
    return result?.next;
  }

  async ringResponse(callId: string, response: RingResponse): Promise<boolean> {
    return this.saveResponse({ callId }, response);
  }

  private async saveResponse(target: { callId: string } | { kind: CallKind }, response: RingResponse) {
    return this.ctx.storage.transaction(async txn => {
      const contacts = await txn.get<ContactRecord[]>("contacts");
      const now = Date.now();
      const item = contacts?.slice().reverse().find(row => row.mode === "ring" && row.state !== "failed"
        && ("callId" in target ? row.callId === target.callId : row.kind === target.kind && now < row.at + ringPolicy.ringSpan));
      if (!item) return false;
      const correctMiss = item.response === "missed" && response === "declined";
      if (item.response && !correctMiss) return true;
      item.response = response;
      if (response === "answered") item.answeredAt = now;
      item.state = "accepted";
      await txn.put("contacts", contacts);
      if (!isAnchor(item.kind)) return true;
      const history = await txn.get<RingHistory>("history") ?? { slots: {}, morningShifts: {} };
      const sending = await txn.get<MissedCall>("delivering");
      if (sending?.at === item.at && sending.kind === item.kind) {
        await txn.delete("delivering");
        history.pending = { ...sending, until: now + ringPolicy.ringSpan };
      }
      if (history.pending?.at === item.at && history.pending.kind === item.kind) {
        if (response !== "answered") history.pending.until = now;
        settleAnswer(history, now, response === "answered" ? history.pending.kind : undefined);
        await txn.put("history", history);
      }
      return true;
    });
  }

  /** サインアウトした端末から、この利用者への着信をすべて外す。 */
  async clear(): Promise<void> {
    this.legacyInFlight = undefined;
    await this.ctx.storage.delete(["rules", "ringSetting", "contact", "done", "calls", "generation", "agreed", "focusStarts",
      "sync", "syncAttempt", "syncDone", "delivering", "contacts", "starts", "apnsUntil", "jevUntil", "quietPlanDate", "quietRequests",
      ...Object.values(devices.voip), ...Object.values(devices.push)]);
    const history = await this.ctx.storage.get<RingHistory>("history");
    if (history) {
      delete history.pending;
      delete history.missed;
      await this.ctx.storage.put("history", history);
    }
    await this.ctx.storage.deleteAlarm();
  }

  async revokeAIConsent(at = Date.now()): Promise<void> {
    const previous = await this.ctx.storage.get<number>("aiRevokedAt");
    await this.ctx.storage.put("aiRevokedAt", Math.max(previous ?? 0, at));
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if (!rules) return;
    delete rules.place;
    await this.ctx.storage.put("rules", { ...rules, aiConsent: false });
  }

  /** 鳴らし直しを取り消し、質問する未応答を一つの通話にだけ渡す。 */
  async answered(kind: CallKind): Promise<MissedCall | undefined> {
    if (kind !== "manual") await this.saveResponse({ kind }, "answered");
    const missed = await this.ctx.storage.transaction(async (txn) => {
      const sending = await txn.get<MissedCall>("delivering");
      const saved = await txn.get<RingHistory>("history");
      if (!saved?.pending && !saved?.missed && sending?.kind !== kind) return;
      const history: RingHistory = saved ?? { slots: {}, morningShifts: {} };
      if (sending?.kind === kind) {
        await txn.delete("delivering");
        history.pending = { ...sending, until: Date.now() + ringPolicy.ringSpan };
      }
      settleAnswer(history, Date.now(), kind === "morning" || kind === "evening" ? kind : undefined);
      const question = kind === "nudge" ? undefined : history.missed;
      if (question) delete history.missed;
      await txn.put("history", history);
      return question;
    });
    if (kind === "morning" || kind === "evening" || missed) {
      const now = Date.now();
      await this.save((await this.stored()).filter((call) =>
        !call.retry || (call.kind !== kind && !(call.kind === missed?.kind && call.at <= now))));
    }
    return missed;
  }

  async restoreUnasked(question: MissedCall): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const history = await txn.get<RingHistory>("history");
      if (!history || !await txn.get<CallRules>("rules") || (history.missed && history.missed.at >= question.at)) return;
      history.missed = question;
      settleAnswer(history, Date.now());
      await txn.put("history", history);
    });
  }

  async applyMissed(rule: MissedRule, profile?: Pick<CallRules, "wakeMinutes" | "eveningMinutes">): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const history = await txn.get<RingHistory>("history") ?? { slots: {}, morningShifts: {} };
      const rules = await txn.get<CallRules>("rules");
      confirmMissed(history, rule, {
        wakeMinutesByWeekday: rules?.wakeMinutesByWeekday,
        wakeMinutes: profile?.wakeMinutes ?? rules?.wakeMinutes,
        eveningMinutes: profile ? profile.eveningMinutes : rules?.eveningMinutes ?? null,
      });
      await txn.put("history", history);
    });
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  private async history(): Promise<RingHistory> {
    return await this.ctx.storage.get<RingHistory>("history") ?? { slots: {}, morningShifts: {} };
  }

  private async rules(): Promise<CallRules | undefined> {
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if (!rules) return;
    const { morningShifts, eveningShifts } = await this.history();
    return { ...rules, morningShifts, eveningShifts };
  }

  /** いまから afterSeconds 秒後に 1 回鳴らす。予定の着信と同じ経路（アラーム → APNs）を通る。 */
  async ringTest(afterSeconds: number): Promise<string> {
    const at = Date.now() + afterSeconds * 1000;
    await this.save([...(await this.stored()), { at, kind: "checkin", test: true }]);
    return new Date(at).toISOString();
  }

  async scheduled() {
    return (await this.stored()).map(({ at, kind, test }) => ({
      at: new Date(at).toISOString(), kind: test ? "test" : kind,
    }));
  }

  async status(): Promise<RingStatus> {
    const calls = upcoming(await this.stored(), Date.now());
    const next = calls[0];
    const registration = await this.ctx.storage.get<string>(Object.values(devices.voip));
    const device = registration.has("voipToken");
    const newestFirst = (await this.storedRings()).slice().reverse();
    return {
      device,
      deviceRegisteredAt: device ? registration.get("deviceRegisteredAt") ?? null : null,
      deviceEnvironment: device ? environmentOf(registration, "voip") : null,
      next: next ? { at: new Date(next.at).toISOString(), kind: next.kind, test: next.test === true } : null,
      morning: nextAnchorAt(calls, "morning"),
      evening: nextAnchorAt(calls, "evening"),
      last: newestFirst[0] ?? null,
      rings: newestFirst,
    };
  }

  override async alarm(): Promise<void> {
    this.handling ??= this.handleAlarm().finally(() => {
      this.legacyInFlight = undefined;
      this.sending = undefined;
      this.handling = undefined;
    });
    return this.handling;
  }

  private async policy(call: Stored, rules: CallRules | undefined, now: number, sending?: string): Promise<RingChoice> {
    if (!canSend(call, rules, now)) return "skip";
    if (call.test) return "ring";
    const [quietPlanDate, starts] = await Promise.all([
      this.ctx.storage.get<string>("quietPlanDate"), this.ctx.storage.get<StartRecord[]>("starts"),
    ]);
    if (!rules) return quietPlanDate === planDateFor(new Date(now).toISOString(), this.env.TIME_ZONE) ? "notify" : "ring";
    if (!rules.ladder) return decideRing(rules, call, [], starts ?? [], now, undefined, { quietPlanDate });
    const [contacts, registration, held, focus] = await Promise.all([
      this.ctx.storage.get<ContactRecord[]>("contacts"),
      this.ctx.storage.get<string>([devices.voip.id, devices.voip.token, devices.push.token]),
      this.ctx.storage.get<number>("apnsUntil"), this.ctx.storage.get<FocusStart[]>("focusStarts"),
    ]);
    if (call.retry === true) return "skip";
    if (held && now < held && call.retry !== "notify") {
      return requiredNotice(call.subject, rules.ladder.plan) ? { notifyAt: held } : "skip";
    }
    const prior = contacts?.filter(item => item.callId !== sending || item.state !== "sending") ?? [];
    const choice = decideRing(rules, call, prior, starts ?? [], now, registration.get(devices.voip.id), {
      quietPlanDate, focus, notifyOnly: call.notifyOnly || call.retry === "notify" || !registration.has(devices.voip.token),
    });
    return choice !== "ring" && !registration.has(devices.push.token) ? "skip" : choice;
  }

  private async handleAlarm(): Promise<void> {
    const now = Date.now();
    const sync = await this.takeSync(now);
    const calls = upcoming(await this.stored(), now);
    const rules = await this.rules();
    const sentNudges = await this.sentNudges(now);
    const due = calls.filter((call) => call.at <= now
      && (call.kind !== "nudge" || call.test || call.subject || canNudge(this.nudgeRules(rules), now, sentNudges)));
    const latestAt = due.at(-1)?.at;
    const waiting = (item: Stored) => item.at === latestAt || requiredNotice(item.subject, rules?.ladder?.plan);
    const overdueAnchors = rules?.ladder ? due.filter(item => isAnchor(item.kind) && !waiting(item)) : [];
    const simultaneous = [...due.filter(waiting), ...overdueAnchors];
    const extras: Stored[] = [];
    const passed: Stored[] = [];
    let call = simultaneous.shift();
    if (!rules?.ladder && !call?.test) this.legacyInFlight = call;
    let initial = call ? await this.policy(call, rules, now) : "skip";
    // 先頭を見送るときも後へ回すときも、同じ時刻に重なった残りはそれぞれの条件で決める。
    while (call && rules?.ladder && (typeof initial === "object" || initial === "skip")) {
      extras.push(...deferLadder(rules, [call], typeof initial === "object" ? initial.notifyAt : now, now, typeof initial === "object"));
      passed.push(call);
      const next = simultaneous.shift();
      if (!next) break;
      call = next;
      initial = await this.policy(call, rules, now);
    }
    const policy = typeof initial === "string" ? initial : "skip";
    const history = await this.history();
    if (history.pending || history.missed) {
      if (call?.retry && history.pending?.kind === call.kind && policy === "ring") {
        history.pending.until = now + ringPolicy.ringSpan;
      }
      settleAnswer(history, now);
      await this.ctx.storage.put("history", history);
    }
    let decision: Decision | undefined = (rules?.ladder && !call?.test) || policy === "notify"
      ? { decision: policy, decisionSource: "default" } : undefined;
    let ladder = rules?.ladder;
    if (policy === "ring" && call && !call.test && !call.retry && isAnchor(call.kind) && call.date && rules) {
      const slot = slotFor(history, call.kind, weekdayOf(call.date));
      const choice = await chooseRing(this.env, rules, call.kind, call.date, now, slot.answers, slot.feedback?.reason)
        .catch(() => undefined);
      const latest = await this.rules();
      if (!latest) return;
      const ready = Date.now();
      const stillDue = call.reconsiderFrom === undefined ? placeAnchor(latest, call.kind, call.date) === call.at
        : reconsiderAt(latest, call.date, ready) === ready;
      const current = stillDue && canSend(call, latest, ready) ? await this.reservation(call, ready) : undefined;
      const allowed = current ? await this.policy(current, latest, ready) : "skip";
      if (!current || allowed === "skip" || typeof allowed !== "string") {
        const kept = (await this.kept(now, call)).filter(other => !passed.some(item => sameCall(item, other)));
        await this.replan([...kept, ...extras], now, { due: passed });
        return;
      }
      call = current;
      ladder = latest.ladder;
      const action = allowed === "ring" && latest.aiConsent ? choice : undefined;
      decision = {
        decision: action === "skip" && call.reconsiderFrom !== undefined ? "notify" : action ?? allowed,
        decisionSource: action ? "jev" : "default",
      };
    }
    if (call && policy !== "skip") {
      const sentAt = Date.now();
      const extra = await this.dispatch(call, decision, sentNudges, ladder);
      if (extra) extras.push(extra);
      if (rules?.ladder && simultaneous.length) {
        extras.push(...deferLadder(rules, simultaneous, sentAt + ringPolicy.spacing, now, true));
      }
    }
    this.legacyInFlight = undefined;
    if (rules && !await this.ctx.storage.get<CallRules>("rules")) return;
    const kept = (await this.kept(now, call)).filter((other) => other.at > now);
    await this.replan([...kept, ...extras], now, { due });
    if (sync && (!rules?.ladder || (await this.ctx.storage.get<number>("apnsUntil") ?? 0) <= Date.now())) {
      const result = await this.deliver("push", (device) => deliverBackgroundPush(this.env, device), "background_push");
      if (!await this.ctx.storage.get("rules")) return;
      if (result?.ok) await this.confirmDelivery("syncDone", sync.kind, sync.date);
    }
  }

  private async confirmDelivery(key: "done" | "syncDone", kind: AnchorKind, date: string) {
    const done = await this.ctx.storage.get<Done>(key) ?? {};
    if (date > (done[kind] ?? "")) await this.ctx.storage.put(key, { ...done, [kind]: date });
  }

  private async reservation(call: Stored, now: number) {
    return upcoming(await this.stored(), now).find(other => other.at <= now && sameCall(other, call));
  }

  private async current(call: Stored, channel: Channel, contact?: ContactRecord) {
    const now = Date.now();
    if (!call.test) {
      const ready = await this.policy(call, await this.rules(), now, contact?.callId);
      if (typeof ready !== "string" || ready === "skip" || (ready === "notify" && channel === "voip")) return false;
    }
    return !!await this.reservation(call, now);
  }

  private async recordContact(contact: ContactRecord, result?: PushResult | null) {
    await this.ctx.storage.transaction(async txn => {
      const contacts = await txn.get<ContactRecord[]>("contacts") ?? [];
      if (result === undefined) {
        const { history, maxRecords } = ringPolicy.learning;
        const recent = contacts.filter(item => item.at > contact.at - history);
        if (recent.length >= maxRecords) {
          const expendable = recent.findIndex(item => item.mode === "notify" || item.state === "failed");
          recent.splice(Math.max(0, expendable), 1);
        }
        await txn.put("contacts", [...recent, contact]);
        return;
      }
      const item = contacts.find(row => row.callId === contact.callId);
      if (!item) return;
      if (result?.ok || item.response) item.state = "accepted";
      else if (result && result.reason === "Cancelled") {
        await txn.put("contacts", contacts.filter(row => row !== item));
        return;
      } else {
        item.state = result?.reason === "NetworkError" ? "uncertain" : "failed";
        if (shouldHold(result)) await txn.put("apnsUntil", Date.now() + ringPolicy.outageHold);
      }
      await txn.put("contacts", contacts);
    });
  }

  private async dispatch(call: Stored, decision: Decision | undefined, sentNudges: number[], ladder: CallRules["ladder"]): Promise<Stored | undefined> {
    const now = Date.now();
    const { kind, date, subject } = call;
    const anchor = isAnchor(kind) && date && !call.test ? { kind, weekday: weekdayOf(date), at: now } : undefined;
    const ring = !decision || decision.decision === "ring";
    let result: PushResult | null = null;
    const permission = await this.permission();
    const until = call.test || (subject && permission.enabled) ? Infinity : permission.until;
    if (until <= now) return;
    const callId = crypto.randomUUID();
    const contact: ContactRecord | undefined = ladder && !call.test && decision?.decision !== "skip"
      ? { key: subjectKey(call, ladder.plan?.date), at: now, kind, mode: ring ? "ring" : "notify", state: "sending", callId } : undefined;
    if (contact) await this.recordContact(contact);
    this.sending = contact?.callId;
    if (ring) {
      if (anchor) await this.ctx.storage.put("delivering", call.retry ? (await this.history()).pending ?? anchor : anchor);
      result = await this.deliver("voip", (device, deviceId) => {
        const short = supportsShortCalls(ladder, deviceId) && subject?.type !== "on_track" ? subject : undefined;
        return deliverVoipPush(this.env, device, {
          callId, kind: subject?.type === "before_event" ? "before_event" : kind,
          expiresAt: new Date(Math.min(until, now + ringPolicy.ringSpan, subject?.type === "action" ? subject.dueAt : Infinity)).toISOString(),
          shortCallKind: short?.type,
          actionId: short?.type === "action" ? short.actionId : undefined,
          taskId: short?.type === "at_risk" ? short.taskId : undefined,
        });
      }, "voip_push", call, contact);
    } else if (decision.decision === "notify") {
      const stage = subject && subject.type !== "action" ? subject.type : kind;
      const alert = decision.decisionSource === "default" && isAnchor(kind) ? "checkin" : stage;
      result = await this.deliver("push", (device) => deliverCallAlert(this.env, device, alert), "alert_push", call, contact);
    }
    this.sending = undefined;
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if ((anchor || contact) && !rules) return;
    if (contact) await this.recordContact(contact, result);
    if (result && !result.ok && result.reason === "Cancelled") {
      if (anchor) await this.ctx.storage.delete("delivering");
      if (ladder || (ring && await this.policy(call, rules, Date.now()) === "notify")) {
        return this.reservation(call, Date.now());
      }
      return;
    }
    const rings = await this.storedRings();
    const record = ringRecord(call, now, result, decision);
    if (isSentNudge(record)) sentNudges.push(now);
    await this.ctx.storage.put({ rings: [...rings, record].slice(-MAX_RING_RECORDS), sentNudges });
    if (!anchor) {
      if (!rules?.ladder || !result || result.ok || !requiredNotice(subject, rules.ladder.plan)) return;
      const held = await this.ctx.storage.get<number>("apnsUntil");
      return held === undefined ? undefined : deferLadder(rules, [call], held, now, true)[0];
    }
    if (result?.ok && date) await this.confirmDelivery("done", anchor.kind, date);
    if (decision?.decision === "skip") return { ...call, reconsiderFrom: now + RECONSIDER_MS };
    if (ring && !await this.ctx.storage.delete("delivering")) return;
    if (ladder && !call.retry && result && !result.ok
      && (ring ? shouldRetry(result) || result.status === 403 : result.status >= 500)) {
      const at = retryAfter(rules, now, kind === "evening" ? date : undefined);
      return at === null ? undefined : { at, kind, date, retry: "notify" };
    }
    if (!ring) return;
    const retryAt = !ladder && !call.retry && shouldRetry(result) ? retryAfter(rules, now, kind === "evening" ? date : undefined) : null;
    if (result?.ok) {
      const history = await this.history();
      const until = ladder || call.retry ? now + ringPolicy.ringSpan
        : now + RETRY_AFTER_MS + (retryAt === null ? 0 : ringPolicy.ringSpan);
      history.pending = { ...(call.retry ? history.pending ?? anchor : anchor), until };
      await this.ctx.storage.put("history", history);
    }
    return retryAt === null ? undefined : { at: retryAt, kind, date, retry: true };
  }

  /** 送信中に再登録された端末を消したり、宛先を書き戻したりしない。 */
  private async deliver(
    channel: Channel, send: (device: PushDevice, deviceId?: string) => Promise<Delivery>, resource: "voip_push" | "background_push" | "alert_push",
    call?: Stored, contact?: ContactRecord,
  ): Promise<PushResult | null> {
    const keys = devices[channel];
    const names = Object.values(keys);
    const registration = await this.ctx.storage.get<string>(names);
    const token = registration.get(keys.token);
    if (!token) return null;
    const environment = environmentOf(registration, channel);
    let delivery: Delivery;
    try {
      const canSend = call ? async () => {
        const current = await this.ctx.storage.get<string>(names);
        return names.every(name => current.get(name) === registration.get(name)) && this.current(call, channel, contact);
      } : undefined;
      delivery = await send({ token, environment, canSend }, registration.get(devices.voip.id));
    } catch {
      logUpstreamStatus("APNs", resource, 0);
      return { ok: false, status: 0, reason: "NetworkError", unregistered: false };
    }
    const { result } = delivery;
    if (result.ok ? delivery.environment !== environment : result.unregistered) {
      const current = await this.ctx.storage.get<string>(names);
      if (names.every((name) => current.get(name) === registration.get(name))) {
        if (result.ok) await this.ctx.storage.put(keys.environment, delivery.environment);
        else await this.ctx.storage.delete(names);
      }
    }
    return result;
  }

  private async syncAttempts() {
    return await this.ctx.storage.get<Done>("syncAttempt") ?? await this.ctx.storage.get<Done>("syncDone") ?? {};
  }

  private async takeSync(now: number): Promise<Sync | undefined> {
    const sync = await this.ctx.storage.get<Sync>("sync");
    if (!sync || sync.at > now || sync.at + SYNC_LEAD_MS <= now) return;
    const attempted = await this.syncAttempts();
    if (sync.date <= (attempted[sync.kind] ?? "")) return;
    await this.ctx.storage.put("syncAttempt", { ...attempted, [sync.kind]: sync.date });
    return sync;
  }

  /** 試しの着信と鳴らし直しは残し、朝・夜・声かけは規則から、合意した時刻の電話は合意と集中の記録から置き直す。 */
  private async replan(
    kept: Stored[], now: number, { earlyEnd, due = [] }: { earlyEnd?: number; due?: Stored[] } = {},
  ): Promise<void> {
    const { enabled } = await this.permission();
    if (!enabled) return this.save(kept.filter(call => call.test));
    const rules = await this.rules();
    const focusStarts = (await this.ctx.storage.get<FocusStart[]>("focusStarts")) ?? [];
    const plan = rules?.ladder?.plan;
    const starts = rules && plan ? observeStarts(plan, await this.ctx.storage.get<StartRecord[]>("starts") ?? [],
      focusStarts, now, rules.timeZone) : [];
    if (starts.length) await this.ctx.storage.put("starts", starts);
    const periods = focusPeriods(starts, focusStarts);
    const nudgeRules = this.nudgeRules(rules);
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    const agreed = (await this.ctx.storage.get<number[]>("agreed")) ?? [];
    const pendingAt = kept.filter(call => call.at <= now && !call.test
      && (call.subject?.type === "action" || call.subject?.type === "before_event"
        || (!rules?.ladder && call.kind === "checkin" && !call.subject))).at(-1)?.at;
    const held = due.filter(call => {
      const { subject } = call;
      if (!rules?.ladder || !periods.length) return false;
      if (subject?.type !== "at_risk" && !(subject?.type === "action" && call.notifyOnly)) return false;
      const deadline = subject.type === "action" && requiredNotice(subject, plan) ? subject.dueAt : undefined;
      return focusReminder(call.at, periods, reminderDelay(rules, subject), deadline).at > now
        && !kept.some(item => subjectKey(item) === subjectKey(call));
    });
    const pending = [...kept, ...held];
    if (rules?.ladder && !this.handling) {
      for (const [index, call] of pending.entries()) {
        if (call.at > now || !requiredNotice(call.subject, plan)) continue;
        const choice = await this.policy(call, rules, now);
        if (typeof choice === "string") continue;
        const [later] = deferLadder(rules, [call], choice.notifyAt, now, true);
        if (later) pending[index] = later;
      }
    }
    const remaining = pending.flatMap((call) => {
      if (call.test) return [call];
      if (call.subject?.type === "action" || call.subject?.type === "before_event") return [];
      if (call.subject?.type === "on_track") return plan?.date === call.subject.date && plan.outlooks.length
        && plan.outlooks.every(row => row.outlook === "ok") ? [call] : [];
      if (call.subject?.type === "at_risk") {
        const { subject } = call;
        if (plan?.date !== subject.date) return [];
        const risks = plan.outlooks.filter(isAtRisk);
        if (!risks.length) return [];
        if (!risks.some(row => row.taskId === subject.taskId)) delete subject.taskId;
        const delay = reminderDelay(nudgeRules, subject);
        return [{ ...call, ...deferForFocus(call.focusDeferredFrom ?? call.at, periods, delay, { now, pending: call }) }];
      }
      if (!isAnchor(call.kind)) return [];
      if (call.retry === true && rules?.ladder) return [];
      if (call.retry === "notify" && !rules?.ladder) return [];
      if (!rules || (call.kind === "morning" ? rules.morningMinutes : rules.eveningMinutes) === null) return [];
      if (call.reconsiderFrom !== undefined && call.date) {
        if (call.date <= (done[call.kind] ?? "")) return [];
        const at = reconsiderAt(rules, call.date, Math.max(now, call.reconsiderFrom));
        if (call.at <= now && at === now) return [call];
        return at === null ? [] : [{ ...call, at }];
      }
      if (!call.retry && call.date) {
        const { kind, date, at } = call;
        return date > (done[kind] ?? "") && placeAnchor(rules, kind, date) === at ? [{ kind, date, at }] : [];
      }
      if (rules.ladder) {
        // 後へ回した朝と夜の通知は、予定が入れば次の空きへ、予定が消えれば元の時刻へ動かす。
        const at = nextLadderTime(rules, call.at <= now ? call.at : Math.max(queuedFrom(call), now));
        if (at === call.at) return [call];
        if (at === undefined || planDateFor(new Date(at).toISOString(), rules.timeZone) !== call.date) return [];
        return [{ ...call, at, queuedFrom: queuedFrom(call) }];
      }
      return canRetry(rules, call.at, call.kind === "evening" ? call.date : undefined) ? [call] : [];
    });
    const legacyStarts = plan ? [] : focusStarts.filter(row => typeof row === "number" || !row.endOnly).map(focusTime);
    const nudges = placeNudges(nudgeRules, agreed, legacyStarts, now,
      await this.sentNudges(now), { periods, pending, earlyEnd });
    // 送信中の連絡は、まだ済んだものに数えない。数えると予約が消え、別環境への再送が取り消される。
    const contacts = rules?.ladder
      ? (await this.ctx.storage.get<ContactRecord[]>("contacts") ?? []).filter(item => item.callId !== this.sending) : [];
    const calls: Stored[] = [...remaining, ...(rules ? planCalls(rules, now, done, pendingAt) : []), ...nudges];
    await this.save(calls.filter(call => {
      if (call.test) return true;
      if (!rules?.ladder) {
        return call.retry === true || !remaining.some(other => other.retry === true && other.kind === call.kind && other.date === call.date);
      }
      return call.at === pendingAt || (isAnchor(call.kind) && call.at <= now) || !handled(rules, call, contacts, starts);
    }));
  }

  private nudgeRules(rules: CallRules | undefined) {
    return rules ?? { timeZone: this.env.TIME_ZONE, busy: [] };
  }

  private async sentNudges(now: number): Promise<number[]> {
    const times = await this.ctx.storage.get<number[]>("sentNudges")
      ?? (await this.storedRings()).filter(isSentNudge).map((record) => Date.parse(record.at));
    return times.filter((at) => at > now - NUDGE_HISTORY_MS);
  }

  private async kept(now: number, handled?: Stored): Promise<Stored[]> {
    const calls = await this.stored();
    if (!handled && this.legacyInFlight) calls.push(this.legacyInFlight);
    return upcoming(calls, now).filter((call) => {
      if (call.test || call.retry) return true;
      if (!handled && this.handling && call.at <= now) return true;
      if (call.subject?.type === "action" && (call.subject.mustToday || call.notifyOnly || call.focusDeferredFrom !== undefined)) return true;
      if (call.subject?.type === "on_track" || call.subject?.type === "at_risk") return call.generation !== handled?.generation;
      if (call.reconsiderFrom === undefined) return false;
      // 判断の途中で同期が入ると、同じ見直しでも予約時刻は変わりうる。
      return handled?.kind !== call.kind || handled.date !== call.date || handled.reconsiderFrom !== call.reconsiderFrom;
    });
  }

  private async stored(): Promise<Stored[]> {
    const calls = await this.ctx.storage.get<Stored[]>("calls") ?? [];
    return this.permitted(calls);
  }

  private async storedRings(): Promise<RingRecord[]> {
    const rings = await this.ctx.storage.get<RingRecord[]>("rings");
    if (rings) return rings;
    const last = await this.ctx.storage.get<RingRecord>("lastRing");
    return last ? [last] : [];
  }

  private async save(calls: Stored[]): Promise<void> {
    const next = upcoming(await this.permitted(calls), Date.now());
    await this.ctx.storage.transaction(async txn => {
      let generation = await txn.get<number>("generation") ?? 0;
      const scheduled = next.map(call => ({ ...call, generation: call.generation ?? ++generation }));
      await txn.put({ calls: scheduled, generation });
    });
    await this.arm(next);
  }

  private async arm(calls: Stored[]): Promise<void> {
    const now = Date.now();
    const next = calls[0]?.at;
    let sync: Sync | undefined;
    const rules = await this.rules();
    if (rules && await this.ctx.storage.get<string>(devices.push.token)) {
      const attempted = await this.syncAttempts();
      const pending = await this.ctx.storage.get<Sync>("sync");
      // 音の鳴らない同期は、着信の許可や用件が無くても、朝と夜の前に計画を読み直すために送る。
      const rung = (await this.ctx.storage.get<Done>("done")) ?? {};
      for (const { at, kind, date } of planCalls(rules, now, rung)) {
        if (!isAnchor(kind) || !date || date <= (attempted[kind] ?? "") || at <= now) continue;
        const syncAt = at - SYNC_LEAD_MS;
        // 別の着信の送信中に時刻を過ぎた同期も、元の予約が続いていれば残す。
        const scheduled = pending?.kind === kind && pending.date === date && pending.at === syncAt;
        if (syncAt < now && !scheduled) continue;
        sync = { at: syncAt, kind, date };
        break;
      }
    }
    if (sync) await this.ctx.storage.put("sync", sync);
    else await this.ctx.storage.delete("sync");
    const deadline = (await this.ctx.storage.get<RingHistory>("history"))?.pending?.until;
    let observation = Infinity;
    const plan = rules?.ladder?.plan;
    if (rules && plan && (await this.permission()).enabled) {
      const starts = await this.ctx.storage.get<StartRecord[]>("starts") ?? [];
      const recorded = new Set(starts.filter(row => planDateFor(new Date(row.at).toISOString(), rules.timeZone) === plan.date)
        .map(row => row.actionId));
      const pending = plannedStarts(plan, [], rules.timeZone)
        .find(row => !recorded.has(row.actionId) && row.start + ringPolicy.learning.observeAfter > now);
      if (pending) observation = pending.start + ringPolicy.learning.observeAfter;
    }
    const alarm = Math.min(next ?? Infinity, sync?.at ?? Infinity, deadline ?? Infinity, observation);
    if (Number.isFinite(alarm)) await this.ctx.storage.setAlarm(Math.max(alarm, now + 1000));
    else await this.ctx.storage.deleteAlarm();
  }
}
