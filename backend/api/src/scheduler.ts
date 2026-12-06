import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { sendVoipPush } from "./apns";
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
}

/** 過ぎた予定を捨て、時刻順に並べ、同じ時刻の重複を除く。 */
export function upcoming(calls: Stored[], now: number): Stored[] {
  const seen = new Set<number>();
  return calls
    .filter((call) => call.at > now - LATE_LIMIT_MS)
    .sort((a, b) => a.at - b.at)
    .filter((call) => !seen.has(call.at) && seen.add(call.at));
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
    const next = upcoming(calls.map((call) => ({ at: Date.parse(call.at), kind: call.kind })), Date.now());
    await this.ctx.storage.put("calls", next);
    await this.arm(next);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const calls = upcoming((await this.ctx.storage.get<Stored[]>("calls")) ?? [], now);
    const due = calls.filter((call) => call.at <= now);
    const rest = calls.filter((call) => call.at > now);
    const token = await this.ctx.storage.get<string>("voipToken");
    const call = due.at(-1);
    if (call && token) {
      const result = await sendVoipPush(this.env, token, {
        callId: crypto.randomUUID(),
        kind: call.kind,
        expiresAt: new Date(now + RING_SECONDS * 1000).toISOString(),
      });
      if (!result.ok && result.unregistered) await this.ctx.storage.delete("voipToken");
    }
    await this.ctx.storage.put("calls", rest);
    await this.arm(rest);
  }

  private async arm(calls: Stored[]): Promise<void> {
    const next = calls[0];
    if (next) await this.ctx.storage.setAlarm(Math.max(next.at, Date.now() + 1000));
    else await this.ctx.storage.deleteAlarm();
  }
}
