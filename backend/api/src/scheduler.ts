import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { deliverBackgroundPush, deliverCallAlert, deliverVoipPush, type ApnsEnvironment, type Delivery, type PushDevice, type PushResult } from "./apns";
import {
  allowsCall, canNudge, canRetry, lastCallAt, placeAnchor, placeNudges, planCalls, reconsiderAt, RETRY_AFTER_MS, retryAfter, weekdayOf,
  type AnchorKind, type CallRules,
} from "./call-rules";
import type { Env } from "./env";
import type { CallKind } from "./models";
import { chooseRing, type RingDecision } from "./ring-decision";
import { confirmMissed, settleAnswer, slotFor, type MissedCall, type MissedRule, type RingHistory } from "./ring-history";
import { logUpstreamStatus } from "./upstream-log";

const RING_SECONDS = 60;
const MAX_RING_RECORDS = 10;
const LATE_LIMIT_MS = 10 * 60_000;
const BUSY_KEPT_MS = 86_400_000;
const NUDGE_HISTORY_MS = 48 * 60 * 60_000;
const SYNC_LEAD_MS = 25 * 60_000;
const RECONSIDER_MS = 30 * 60_000;
/** 着いた直後は荷ほどきや支度をしているので、少し置いてから鳴らす。 */
const SETTLE_MS = 5 * 60_000;
const ARRIVAL_SPACING_MS = 90 * 60_000;
const NEAR_CALL_MS = 45 * 60_000;
const devices = {
  voip: { token: "voipToken", environment: "voipEnvironment", registeredAt: "deviceRegisteredAt" },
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
const timeSpans = z.object({ start: instant, end: instant }).array().max(400);

/** `PUT /v1/calls/schedule` の本文。予定はタイトルを含めず、時間帯だけを受け取る。 */
export const callRulesInput = z.object({
  timeZone: z.string().max(64).refine(knownTimeZone),
  morningMinutes: z.number().int().min(240).max(780).nullable(),
  eveningMinutes: z.number().int().min(1080).max(1560).nullable(),
  bedtimeMinutes: z.number().int().min(1200).max(1680),
  busy: timeSpans,
  avoidCalls: timeSpans.optional(),
  checkinAfter: instant.array().max(24),
  wakeMinutesByWeekday: z.array(z.number().int().min(0).max(1439).multipleOf(15)).length(7).optional(),
  place: z.strictObject({ label: z.enum(["home", "work", "away"]), observedAt: instant }).optional(),
  aiConsent: z.boolean().optional(),
});
export type CallRulesInput = z.input<typeof callRulesInput>;

type RingKind = "morning" | "evening" | "checkin" | "nudge";

interface Stored {
  at: number;
  kind: RingKind;
  /** 本人が「試しに鳴らす」で入れた着信。アプリが規則を送り直しても残す。 */
  test?: true;
  /** 場所に着いたときの着信。離れるか、集中か通話を始めたら消す。 */
  arrival?: true;
  /** 朝・夜に出なかったときの鳴らし直し。出たら消す。 */
  retry?: true;
  reconsiderFrom?: number;
  /** 朝・夜がどの日のぶんか。鳴らしたら、その日を済みにする。 */
  date?: string;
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
type Sync = { at: number; kind: AnchorKind; date: string };

/** 過ぎた予定を捨て、時刻順に並べ、同じ時刻の重複を除く。 */
export function upcoming(calls: Stored[], now: number): Stored[] {
  const seen = new Set<number>();
  return calls
    .filter((call) => call.at > now - LATE_LIMIT_MS)
    .sort((a, b) => a.at - b.at)
    .filter((call) => !seen.has(call.at) && seen.add(call.at));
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

function canSend(call: Stored, rules: CallRules | undefined, now: number): boolean {
  if (call.test) return true;
  if (isAnchor(call.kind) && (!rules || rules[`${call.kind}Minutes`] === null)) return false;
  if (call.kind === "evening" && call.date && rules && now > lastCallAt(rules, call.date, RING_SECONDS * 1000)) return false;
  return allowsCall(rules, now);
}

function isSentNudge(record: RingRecord): boolean {
  return record.kind === "nudge" && !record.test && record.outcome === "sent";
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
  async setDevice(token: string, environment: ApnsEnvironment, channel: Channel = "voip"): Promise<void> {
    const keys = devices[channel];
    await this.ctx.storage.put({ [keys.token]: token, [keys.environment]: environment, [keys.registeredAt]: new Date().toISOString() });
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
    await this.ctx.storage.put("rules", rules);
    await this.replan(await this.kept(now), now);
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

  async setQuestion(until: number, updatedAt: number): Promise<void> {
    await this.ctx.storage.transaction(async txn => {
      const current = await txn.get<Contact>("contact");
      if (current && (current.updatedAt > updatedAt || (current.updatedAt === updatedAt && current.until === 0))) return;
      await txn.put("contact", { until, updatedAt });
    });
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  /** 朝・夜・予定後は計画が変わる質問が要る。取りかかりの電話は、始める行動そのものが用件になる。 */
  private async automaticUntil(call?: Stored): Promise<number> {
    const [permission, contact] = await Promise.all([
      this.ctx.storage.get<RingSetting>("ringSetting"), this.ctx.storage.get<Contact>("contact"),
    ]);
    if (!permission?.enabled) return 0;
    const until = call?.kind === "nudge" ? call.at + LATE_LIMIT_MS : contact?.until ?? 0;
    return until > Date.now() ? until : 0;
  }

  private async permitted(calls: Stored[]) {
    const allowed = await Promise.all(calls.map(async call => call.test || call.at < await this.automaticUntil(call)));
    return calls.filter((_, index) => allowed[index]);
  }

  /** 着いた場所で話せそうなら着信を1件置く。置けないときは null を返し、端末は通知で知らせる。 */
  async ringOnArrival(): Promise<string | null> {
    const now = Date.now();
    const at = now + SETTLE_MS;
    const call: Stored = { at, kind: "nudge", arrival: true };
    const [rules, calls, rings, token] = await Promise.all([
      this.rules(), this.stored(), this.storedRings(), this.ctx.storage.get<string>(devices.voip.token),
    ]);
    if (!token || !rules || !await this.automaticUntil(call) || !canNudge(rules, at, await this.sentNudges(now))) return null;
    if (calls.some(other => Math.abs(other.at - at) < NEAR_CALL_MS)) return null;
    if (rings.some(ring => !ring.test && ring.outcome === "sent" && at - Date.parse(ring.at) < ARRIVAL_SPACING_MS)) return null;
    await this.save([...calls, call]);
    return new Date(at).toISOString();
  }

  async cancelArrival(): Promise<void> {
    await this.save((await this.stored()).filter(call => !call.arrival));
  }

  /** 通話で合意した開始時刻（エポックミリ秒）。DB の planned_at を API が読んで渡す。 */
  async setAgreed(starts: number[]): Promise<void> {
    await this.ctx.storage.put("agreed", starts);
    const now = Date.now();
    await this.replan(await this.kept(now), now);
  }

  /** 集中を始めた。合意した時刻の電話のうち、これで始めたことになるものを置かない。 */
  async focusStarted(at: number): Promise<void> {
    const now = Date.now();
    const starts = (await this.ctx.storage.get<number[]>("focusStarts")) ?? [];
    await this.ctx.storage.put("focusStarts", [...starts.filter((started) => started > now - BUSY_KEPT_MS), at]);
    await this.cancelArrival();
    await this.replan(await this.kept(now), now);
  }

  /** サインアウトした端末から、この利用者への着信をすべて外す。 */
  async clear(): Promise<void> {
    await this.ctx.storage.delete(["rules", "ringSetting", "contact", "done", "calls", "agreed", "focusStarts", "sync", "syncDone", "delivering",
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
    await this.cancelArrival();
    if (kind === "nudge") return;
    const missed = await this.ctx.storage.transaction(async (txn) => {
      const sending = await txn.get<MissedCall>("delivering");
      const saved = await txn.get<RingHistory>("history");
      if (!saved?.pending && !saved?.missed && sending?.kind !== kind) return;
      const history: RingHistory = saved ?? { slots: {}, morningShifts: {} };
      if (sending?.kind === kind) {
        await txn.delete("delivering");
        history.pending = { ...sending, until: Date.now() + RING_SECONDS * 1000 };
      }
      settleAnswer(history, Date.now(), kind === "morning" || kind === "evening" ? kind : undefined);
      const question = history.missed;
      delete history.missed;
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
    const now = Date.now();
    const sync = await this.takeSync(now);
    const calls = upcoming(await this.stored(), now);
    const rules = await this.rules();
    const sentNudges = await this.sentNudges(now);
    const due = calls.filter((call) => call.at <= now
      && (call.kind !== "nudge" || call.test || canNudge(this.nudgeRules(rules), now, sentNudges)));
    const call = due.at(-1);
    const history = await this.history();
    if (history.pending || history.missed) {
      if (call?.retry && history.pending?.kind === call.kind && canSend(call, rules, now)) {
        history.pending.until = now + RING_SECONDS * 1000;
      }
      settleAnswer(history, now);
      await this.ctx.storage.put("history", history);
    }
    let decision: Decision | undefined;
    if (call && !call.test && !call.retry && isAnchor(call.kind) && call.date && rules) {
      const slot = slotFor(history, call.kind, weekdayOf(call.date));
      const choice = await chooseRing(this.env, rules, call.kind, call.date, now, slot.answers, slot.feedback?.reason)
        .catch(() => undefined);
      const latest = await this.rules();
      if (!latest) return;
      const ready = Date.now();
      const stillDue = call.reconsiderFrom === undefined ? placeAnchor(latest, call.kind, call.date) === call.at
        : reconsiderAt(latest, call.date, ready) === ready;
      if (!stillDue || !canSend(call, latest, ready)) {
        await this.replan(await this.kept(now, call), now);
        return;
      }
      const action = latest.aiConsent ? choice : undefined;
      decision = {
        decision: action === "skip" && call.reconsiderFrom !== undefined ? "notify" : action ?? "ring",
        decisionSource: action ? "jev" : "default",
      };
    }
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    for (const { kind, date } of due) {
      if (isAnchor(kind) && date !== undefined && date > (done[kind] ?? "")) done[kind] = date;
    }
    await this.ctx.storage.put("done", done);
    const extra = call && canSend(call, await this.ctx.storage.get<CallRules>("rules"), Date.now())
      ? await this.dispatch(call, decision, sentNudges) : undefined;
    if (rules && !await this.ctx.storage.get<CallRules>("rules")) return;
    const kept = (await this.kept(now, call)).filter((other) => other.at > now);
    if (extra) kept.push(extra);
    await this.replan(kept, now);
    if (sync) await this.deliver("push", (device) => deliverBackgroundPush(this.env, device), "background_push");
  }

  private async dispatch(call: Stored, decision: Decision | undefined, sentNudges: number[]): Promise<Stored | undefined> {
    const now = Date.now();
    const { kind, date } = call;
    const anchor = isAnchor(kind) && date && !call.test ? { kind, weekday: weekdayOf(date), at: now } : undefined;
    const ring = !decision || decision.decision === "ring";
    let result: PushResult | null = null;
    const until = call.test ? Infinity : await this.automaticUntil(call);
    if (until <= now) return;
    if (ring) {
      if (anchor) await this.ctx.storage.put("delivering", call.retry ? (await this.history()).pending ?? anchor : anchor);
      result = await this.deliver("voip", (device) => deliverVoipPush(this.env, device, {
        callId: crypto.randomUUID(), kind, expiresAt: new Date(Math.min(until, now + RING_SECONDS * 1000)).toISOString(),
      }), "voip_push", call);
    } else if (anchor && decision.decision === "notify") {
      result = await this.deliver("push", (device) => deliverCallAlert(this.env, device, anchor.kind), "alert_push", call);
    }
    const rules = await this.ctx.storage.get<CallRules>("rules");
    if (anchor && !rules) return;
    const rings = await this.storedRings();
    const record = ringRecord(call, now, result, decision);
    if (isSentNudge(record)) sentNudges.push(now);
    await this.ctx.storage.put({ rings: [...rings, record].slice(-MAX_RING_RECORDS), sentNudges });
    if (!anchor) return;
    if (decision?.decision === "skip") return { ...call, reconsiderFrom: now + RECONSIDER_MS };
    if (!ring || !await this.ctx.storage.delete("delivering")) return;
    const retryAt = !call.retry && shouldRetry(result) ? retryAfter(rules, now, kind === "evening" ? date : undefined) : null;
    if (result?.ok) {
      const history = await this.history();
      const until = call.retry ? now + RING_SECONDS * 1000
        : now + RETRY_AFTER_MS + (retryAt === null ? 0 : RING_SECONDS * 1000);
      history.pending = { ...(call.retry ? history.pending ?? anchor : anchor), until };
      await this.ctx.storage.put("history", history);
    }
    return retryAt === null ? undefined : { at: retryAt, kind, date, retry: true };
  }

  /** 送信中に再登録された端末を消したり、宛先を書き戻したりしない。 */
  private async deliver(
    channel: Channel, send: (device: PushDevice) => Promise<Delivery>, resource: "voip_push" | "background_push" | "alert_push",
    automatic?: Stored,
  ): Promise<PushResult | null> {
    const keys = devices[channel];
    const names = Object.values(keys);
    const registration = await this.ctx.storage.get<string>(names);
    const token = registration.get(keys.token);
    if (!token) return null;
    const environment = environmentOf(registration, channel);
    let delivery: Delivery;
    try {
      const canSend = !automatic || automatic.test ? undefined : async () => await this.automaticUntil(automatic) > Date.now();
      delivery = await send({ token, environment, canSend });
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

  /** 端末から同日の予定が戻ってくる前に、朝・夜それぞれの送信を済みにする。 */
  private async takeSync(now: number): Promise<boolean> {
    const sync = await this.ctx.storage.get<Sync>("sync");
    if (!sync || sync.at > now || sync.at + SYNC_LEAD_MS <= now) return false;
    const done = (await this.ctx.storage.get<Done>("syncDone")) ?? {};
    if (sync.date <= (done[sync.kind] ?? "")) return false;
    await this.ctx.storage.put("syncDone", { ...done, [sync.kind]: sync.date });
    return true;
  }

  /** 試しの着信と鳴らし直しは残し、朝・夜・声かけは規則から、合意した時刻の電話は合意と集中の記録から置き直す。 */
  private async replan(kept: Stored[], now: number): Promise<void> {
    const contact = await this.automaticUntil() > 0;
    const rules = await this.rules();
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    const agreed = (await this.ctx.storage.get<number[]>("agreed")) ?? [];
    const focusStarts = (await this.ctx.storage.get<number[]>("focusStarts")) ?? [];
    const remaining = kept.flatMap((call) => {
      if (call.test) return [call];
      if (call.arrival) return canNudge(this.nudgeRules(rules), call.at, []) ? [call] : [];
      if (!rules || (call.kind === "morning" ? rules.morningMinutes : rules.eveningMinutes) === null) return [];
      if (call.reconsiderFrom !== undefined && call.date) {
        const at = reconsiderAt(rules, call.date, Math.max(now, call.reconsiderFrom));
        return at === null ? [] : [{ ...call, at }];
      }
      return canRetry(rules, call.at, call.kind === "evening" ? call.date : undefined) ? [call] : [];
    });
    const nudges = placeNudges(this.nudgeRules(rules), agreed, focusStarts, now, await this.sentNudges(now));
    await this.save([...remaining, ...(rules && contact ? planCalls(rules, now, done) : []), ...nudges]);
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
    return upcoming(await this.stored(), now).filter((call) => {
      if (call.test || call.retry || call.arrival) return true;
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
    await this.ctx.storage.put("calls", next);
    await this.arm(next);
  }

  private async arm(calls: Stored[]): Promise<void> {
    const now = Date.now();
    const next = calls[0]?.at;
    let sync: Sync | undefined;
    const rules = await this.rules();
    if (rules && await this.ctx.storage.get<string>(devices.push.token)) {
      const done = (await this.ctx.storage.get<Done>("syncDone")) ?? {};
      const pending = await this.ctx.storage.get<Sync>("sync");
      // 音の鳴らない同期は、着信の許可や用件が無くても、朝と夜の前に計画を読み直すために送る。
      const rung = (await this.ctx.storage.get<Done>("done")) ?? {};
      for (const { at, kind, date } of planCalls(rules, now, rung)) {
        if (!isAnchor(kind) || !date || date <= (done[kind] ?? "") || at <= now) continue;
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
    const alarm = Math.min(next ?? Infinity, sync?.at ?? Infinity, deadline ?? Infinity);
    if (Number.isFinite(alarm)) await this.ctx.storage.setAlarm(Math.max(alarm, now + 1000));
    else await this.ctx.storage.deleteAlarm();
  }
}
