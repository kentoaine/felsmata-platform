import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { sendVoipPush, type PushResult } from "./apns";
import { planCalls, retryAfter, type AnchorKind, type CallRules } from "./call-rules";
import type { Env } from "./env";

const RING_SECONDS = 60;
const LATE_LIMIT_MS = 10 * 60_000;
const BUSY_KEPT_MS = 86_400_000;

function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const instant = z.iso.datetime({ offset: true }).transform((value) => Date.parse(value));

/** `PUT /v1/calls/schedule` の本文。予定はタイトルを含めず、時間帯だけを受け取る。 */
export const callRulesInput = z.object({
  timeZone: z.string().max(64).refine(knownTimeZone),
  morningMinutes: z.number().int().min(240).max(780).nullable(),
  eveningMinutes: z.number().int().min(1080).max(1560).nullable(),
  bedtimeMinutes: z.number().int().min(1200).max(1680),
  busy: z.object({ start: instant, end: instant }).array().max(400),
  checkinAfter: instant.array().max(24),
});
export type CallRulesInput = z.input<typeof callRulesInput>;

type RingKind = "morning" | "evening" | "checkin";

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
  next: { at: string; kind: RingKind; test: boolean } | null;
  morning: string | null;
  evening: string | null;
  last: RingRecord | null;
}

type Done = Partial<Record<AnchorKind, string>>;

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
  return kind !== "checkin";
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
  async setDevice(token: string): Promise<void> {
    await this.ctx.storage.put("voipToken", token);
  }

  async setRules(input: z.output<typeof callRulesInput>): Promise<void> {
    const now = Date.now();
    const rules: CallRules = {
      timeZone: input.timeZone,
      morningMinutes: input.morningMinutes,
      eveningMinutes: input.eveningMinutes,
      bedtimeMinutes: input.bedtimeMinutes,
      busy: input.busy.filter((span) => span.end > span.start && span.end > now - BUSY_KEPT_MS),
      checkinAfter: input.checkinAfter,
    };
    await this.ctx.storage.put("rules", rules);
    await this.replan(await this.kept(now), now);
  }

  /** サインアウトした端末から、この利用者への着信をすべて外す。 */
  async clear(): Promise<void> {
    await this.ctx.storage.delete(["rules", "done", "voipToken", "calls"]);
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

  async status(): Promise<RingStatus> {
    const calls = upcoming(await this.stored(), Date.now());
    const next = calls[0];
    return {
      device: (await this.ctx.storage.get<string>("voipToken")) !== undefined,
      next: next ? { at: new Date(next.at).toISOString(), kind: next.kind, test: next.test === true } : null,
      morning: nextAnchorAt(calls, "morning"),
      evening: nextAnchorAt(calls, "evening"),
      last: (await this.ctx.storage.get<RingRecord>("lastRing")) ?? null,
    };
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const calls = upcoming(await this.stored(), now);
    const due = calls.filter((call) => call.at <= now);
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    for (const { kind, date } of due) {
      if (isAnchor(kind) && date !== undefined && date > (done[kind] ?? "")) done[kind] = date;
    }
    await this.ctx.storage.put("done", done);
    const kept = calls.filter((call) => call.at > now && (call.test || call.retry));
    const call = due.at(-1);
    if (call) {
      const token = await this.ctx.storage.get<string>("voipToken");
      const result = token
        ? await sendVoipPush(this.env, token, {
            callId: crypto.randomUUID(),
            kind: call.kind,
            expiresAt: new Date(now + RING_SECONDS * 1000).toISOString(),
          })
        : null;
      await this.ctx.storage.put("lastRing", ringRecord(call, now, result));
      if (result && !result.ok && result.unregistered) await this.ctx.storage.delete("voipToken");
      const retryAt = result && isAnchor(call.kind) && call.date !== undefined
        ? retryAfter(await this.ctx.storage.get<CallRules>("rules"), now)
        : null;
      if (retryAt !== null) kept.push({ at: retryAt, kind: call.kind, retry: true });
    }
    await this.replan(kept, now);
  }

  /** 試しの着信と鳴らし直しは残し、朝・夜・声かけは規則から置き直す。 */
  private async replan(kept: Stored[], now: number): Promise<void> {
    const rules = await this.ctx.storage.get<CallRules>("rules");
    const done = (await this.ctx.storage.get<Done>("done")) ?? {};
    await this.save([...kept, ...(rules ? planCalls(rules, now, done) : [])]);
  }

  private async kept(now: number): Promise<Stored[]> {
    return upcoming(await this.stored(), now).filter((call) => call.test || call.retry);
  }

  private async stored(): Promise<Stored[]> {
    return (await this.ctx.storage.get<Stored[]>("calls")) ?? [];
  }

  private async save(calls: Stored[]): Promise<void> {
    const next = upcoming(calls, Date.now());
    await this.ctx.storage.put("calls", next);
    await this.arm(next);
  }

  private async arm(calls: Stored[]): Promise<void> {
    const next = calls[0];
    if (next) await this.ctx.storage.setAlarm(Math.max(next.at, Date.now() + 1000));
    else await this.ctx.storage.deleteAlarm();
  }
}
