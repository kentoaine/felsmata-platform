import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { deliverBackgroundPush, deliverVoipPush, type ApnsEnvironment, type Delivery, type PushDevice, type PushResult } from "./apns";
import { allowsCall, canNudge, placeNudges, planCalls, retryAfter, type AnchorKind, type CallRules } from "./call-rules";
import type { Env } from "./env";
import { logUpstreamStatus } from "./upstream-log";

const RING_SECONDS = 60;
const MAX_RING_RECORDS = 10;
const LATE_LIMIT_MS = 10 * 60_000;
const BUSY_KEPT_MS = 86_400_000;
const NUDGE_HISTORY_MS = 48 * 60 * 60_000;
const SYNC_LEAD_MS = 25 * 60_000;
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
  /** 朝・夜に出なかったときの鳴らし直し。出たら消す。 */
  retry?: true;
  /** 朝・夜がどの日のぶんか。鳴らしたら、その日を済みにする。 */
  date?: string;
}

/** 直近に鳴らそうとした結果。端末のトークンや鍵は含めない。 */
export interface RingRecord {
  at: string;
  kind: RingKind;
  test: boolean;
  outcome: "sent" | "failed" | "no_device";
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

export function ringRecord(call: Stored, now: number, result: PushResult | null): RingRecord {
  const base = { at: new Date(now).toISOString(), kind: call.kind, test: call.test === true };
  if (!result) return { ...base, outcome: "no_device", status: null, reason: null };
  if (result.ok) return { ...base, outcome: "sent", status: 200, reason: null };
  return { ...base, outcome: "failed", status: result.status, reason: result.reason };
}

function isAnchor(kind: RingKind): kind is AnchorKind {
  return kind === "morning" || kind === "evening";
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
  const anchor = calls.find((call) => call.kind === kind && call.date !== undefined);
  return anchor ? new Date(anchor.at).toISOString() : null;
}

export function schedulerFor(env: Pick<Env, "CALL_SCHEDULER">, userId: string): DurableObjectStub<CallScheduler> {
  return env.CALL_SCHEDULER.get(env.CALL_SCHEDULER.idFromName(userId));
}

/**
 * 利用者ごとに 1 つ。アプリから受け取った規則（朝夜の時刻・予定の時間帯・声かけの候補）と端末のトークンを持つ。
 * 鳴らすたびに次の朝・夜を自分で置き直すので、アプリが何日開かれなくても朝と夜は鳴る。DB には触らない。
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

  async setRules(input: z.output<typeof callRulesInput> & Pick<CallRules, "morningCallAuto" | "wakeMinutes">): Promise<void> {
    const now = Date.now();
    const rules: CallRules = {
      ...input,
      busy: input.busy.filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
      avoidCalls: (input.avoidCalls ?? []).filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
    };
    await this.ctx.storage.put("rules", rules);
    await this.replan(await this.kept(now), now);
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
    await this.replan(await this.kept(now), now);
  }

  /** サインアウトした端末から、この利用者への着信をすべて外す。 */
  async clear(): Promise<void> {
    await this.ctx.storage.delete(["rules", "done", "calls", "agreed", "focusStarts", "sync", "syncDone",
      ...Object.values(devices.voip), ...Object.values(devices.push)]);
    await this.ctx.storage.deleteAlarm();
  }

  /** 朝・夜の通話が始まった。その種類の鳴らし直しを取り消す。 */
  async answered(kind: AnchorKind): Promise<void> {
    const calls = await this.stored();
    await this.save(calls.filter((call) => !(call.retry && call.kind === kind)));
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
    const rules = await this.ctx.storage.get<CallRules>("rules");
    const sentNudges = await this.sentNudges(now);
    const due = calls.filter((call) => call.at <= now
      && (call.kind !== "nudge" || call.test || canNudge(this.nudgeRules(rules), now, sentNudges)));
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    for (const { kind, date } of due) {
      if (isAnchor(kind) && date !== undefined && date > (done[kind] ?? "")) done[kind] = date;
    }
    await this.ctx.storage.put("done", done);
    const call = due.at(-1);
    let retryAt: number | null = null;
    if (call && (call.test || allowsCall(await this.ctx.storage.get<CallRules>("rules"), now))) {
      const result = await this.deliver("voip", (device) => deliverVoipPush(this.env, device, {
        callId: crypto.randomUUID(),
        kind: call.kind,
        expiresAt: new Date(now + RING_SECONDS * 1000).toISOString(),
      }));
      const rings = await this.storedRings();
      const record = ringRecord(call, now, result);
      if (isSentNudge(record)) sentNudges.push(now);
      await this.ctx.storage.put({ rings: [...rings, record].slice(-MAX_RING_RECORDS), sentNudges });
      if (isAnchor(call.kind) && call.date !== undefined && !call.retry && shouldRetry(result)) {
        retryAt = retryAfter(await this.ctx.storage.get<CallRules>("rules"), now);
      }
    }
    // 送信の間に届いた試しの着信や応答を消さないよう、保存済みの予定から読み直す。
    const kept = upcoming(await this.stored(), now).filter((c) => c.at > now && (c.test || c.retry));
    if (retryAt !== null && call) kept.push({ at: retryAt, kind: call.kind, retry: true });
    await this.replan(kept, now);
    // 次の着信を先に予約する。同期の失敗で同じアラーム（着信を含む）が再実行されないようにする。
    if (sync) {
      try {
        await this.deliver("push", (device) => deliverBackgroundPush(this.env, device));
      } catch {
        logUpstreamStatus("APNs", "background_push", 0);
      }
    }
  }

  /** 送信中に再登録された端末を消したり、宛先を書き戻したりしない。 */
  private async deliver(channel: Channel, send: (device: PushDevice) => Promise<Delivery>): Promise<PushResult | null> {
    const keys = devices[channel];
    const names = Object.values(keys);
    const registration = await this.ctx.storage.get<string>(names);
    const token = registration.get(keys.token);
    if (!token) return null;
    const environment = environmentOf(registration, channel);
    const delivery = await send({ token, environment });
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
    const rules = await this.ctx.storage.get<CallRules>("rules");
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    const agreed = (await this.ctx.storage.get<number[]>("agreed")) ?? [];
    const focusStarts = (await this.ctx.storage.get<number[]>("focusStarts")) ?? [];
    const remaining = kept.filter((call) => call.test || (allowsCall(rules, call.at)
      && (call.kind === "morning" ? rules?.morningMinutes : rules?.eveningMinutes) !== null));
    const nudges = placeNudges(this.nudgeRules(rules), agreed, focusStarts, now, await this.sentNudges(now));
    await this.save([...remaining, ...(rules ? planCalls(rules, now, done) : []), ...nudges]);
  }

  private nudgeRules(rules: CallRules | undefined) {
    return rules ?? { timeZone: this.env.TIME_ZONE, busy: [] };
  }

  private async sentNudges(now: number): Promise<number[]> {
    const times = await this.ctx.storage.get<number[]>("sentNudges")
      ?? (await this.storedRings()).filter(isSentNudge).map((record) => Date.parse(record.at));
    return times.filter((at) => at > now - NUDGE_HISTORY_MS);
  }

  private async kept(now: number): Promise<Stored[]> {
    return upcoming(await this.stored(), now).filter((call) => call.test || call.retry);
  }

  private async stored(): Promise<Stored[]> {
    return (await this.ctx.storage.get<Stored[]>("calls")) ?? [];
  }

  private async storedRings(): Promise<RingRecord[]> {
    const rings = await this.ctx.storage.get<RingRecord[]>("rings");
    if (rings) return rings;
    const last = await this.ctx.storage.get<RingRecord>("lastRing");
    return last ? [last] : [];
  }

  private async save(calls: Stored[]): Promise<void> {
    const next = upcoming(calls, Date.now());
    await this.ctx.storage.put("calls", next);
    await this.arm(next);
  }

  private async arm(calls: Stored[]): Promise<void> {
    const now = Date.now();
    const next = calls[0]?.at;
    let sync: Sync | undefined;
    if (next !== undefined && await this.ctx.storage.get<string>(devices.push.token)) {
      const done = (await this.ctx.storage.get<Done>("syncDone")) ?? {};
      const pending = await this.ctx.storage.get<Sync>("sync");
      for (const { at, kind, date } of calls) {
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
    if (next !== undefined) await this.ctx.storage.setAlarm(Math.max(Math.min(next, sync?.at ?? next), now + 1000));
    else await this.ctx.storage.deleteAlarm();
  }
}
