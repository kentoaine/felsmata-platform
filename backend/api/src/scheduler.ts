import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { sendVoipPush, type PushResult } from "./apns";
import type { Env } from "./env";

const RING_SECONDS = 60;
const LATE_LIMIT_MS = 10 * 60_000;

export const plannedCall = z.object({
  at: z.iso.datetime({ offset: true }),
  kind: z.enum(["morning", "evening", "checkin"]),
});
export type PlannedCall = z.infer<typeof plannedCall>;

interface Stored {
  at: number;
  kind: PlannedCall["kind"];
  /** 本人が「試しに鳴らす」で入れた着信。アプリが予定を送り直しても残す。 */
  test?: true;
}

/** 直近に鳴らそうとした結果。端末のトークンや鍵は含めない。 */
export interface RingRecord {
  at: string;
  kind: PlannedCall["kind"];
  test: boolean;
  outcome: "sent" | "failed" | "no_device";
  status: number | null;
  reason: string | null;
}

export interface RingStatus {
  device: boolean;
  next: { at: string; kind: PlannedCall["kind"]; test: boolean } | null;
  last: RingRecord | null;
}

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

/**
 * 利用者ごとに 1 つ。着信の時刻と端末のトークンだけを持ち、時刻が来たら着信の合図を送る。
 * DB には触らないので、サービスキーなしで定時の着信ができる。
 */
export class CallScheduler extends DurableObject<Env> {
  async setDevice(token: string): Promise<void> {
    await this.ctx.storage.put("voipToken", token);
  }

  async setCalls(calls: PlannedCall[]): Promise<void> {
    const tests = (await this.stored()).filter((call) => call.test);
    await this.save([...calls.map((call) => ({ at: Date.parse(call.at), kind: call.kind })), ...tests]);
  }

  /** いまから afterSeconds 秒後に 1 回鳴らす。予定の着信と同じ経路（アラーム → APNs）を通る。 */
  async ringTest(afterSeconds: number): Promise<string> {
    const at = Date.now() + afterSeconds * 1000;
    const planned = (await this.stored()).filter((call) => !call.test);
    await this.save([...planned, { at, kind: "checkin", test: true }]);
    return new Date(at).toISOString();
  }

  async status(): Promise<RingStatus> {
    const next = upcoming(await this.stored(), Date.now())[0];
    return {
      device: (await this.ctx.storage.get<string>("voipToken")) !== undefined,
      next: next ? { at: new Date(next.at).toISOString(), kind: next.kind, test: next.test === true } : null,
      last: (await this.ctx.storage.get<RingRecord>("lastRing")) ?? null,
    };
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const calls = upcoming(await this.stored(), now);
    const due = calls.filter((call) => call.at <= now);
    const rest = calls.filter((call) => call.at > now);
    const token = await this.ctx.storage.get<string>("voipToken");
    const call = due.at(-1);
    if (call) {
      const result = token
        ? await sendVoipPush(this.env, token, {
            callId: crypto.randomUUID(),
            kind: call.kind,
            expiresAt: new Date(now + RING_SECONDS * 1000).toISOString(),
          })
        : null;
      await this.ctx.storage.put("lastRing", ringRecord(call, now, result));
      if (result && !result.ok && result.unregistered) await this.ctx.storage.delete("voipToken");
    }
    await this.ctx.storage.put("calls", rest);
    await this.arm(rest);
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
