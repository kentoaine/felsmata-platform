import { ApnsClient, ApnsError, Notification, Priority, PushType } from "@fivesheepco/cloudflare-apns2";
import type { Env } from "./env";
import type { CallKind } from "./models";
import { logUpstreamStatus } from "./upstream-log";

export interface VoipPush {
  callId: string;
  kind: CallKind;
  expiresAt: string;
}

/** status は APNs の HTTP ステータス。APNs に届く前に失敗したときは 0。reason は APNs の理由コードか、こちらで付けた分類名。 */
export type PushResult = { ok: true } | { ok: false; status: number; reason: string; unregistered: boolean };

const DEVICE_TOKEN = /^[0-9a-f]{64,200}$/i;
const clients = new Map<string, ApnsClient>();

function clientFor(env: Env): ApnsClient {
  const key = `${env.APNS_TEAM_ID}:${env.APNS_KEY_ID}:${env.APNS_HOST}`;
  let client = clients.get(key);
  if (!client) {
    client = new ApnsClient({
      team: env.APNS_TEAM_ID,
      keyId: env.APNS_KEY_ID,
      signingKey: env.APNS_PRIVATE_KEY.replace(/\\n/g, "\n"),
      host: env.APNS_HOST,
      defaultTopic: env.APNS_VOIP_TOPIC,
    });
    clients.set(key, client);
  }
  return client;
}

/** 着信の合図だけを送る。中身（予定やタスク）は APNs に載せない。 */
export function voipNotification(deviceToken: string, push: VoipPush, topic: string): Notification {
  return new Notification(deviceToken, {
    type: PushType.voip,
    topic,
    priority: Priority.immediate,
    expiration: 0,
    data: { callId: push.callId, kind: push.kind, callerName: "FELSMATA", expiresAt: push.expiresAt },
  });
}

/** 鍵の読み込みと署名の失敗は DOMException、通信の失敗は TypeError で届く。鍵の値は結果に含めない。 */
function failureBeforeApns(error: unknown): PushResult {
  const reason = error instanceof DOMException ? "InvalidSigningKey" : "NetworkError";
  return { ok: false, status: 0, reason, unregistered: false };
}

export async function sendVoipPush(env: Env, deviceToken: string, push: VoipPush): Promise<PushResult> {
  if (!DEVICE_TOKEN.test(deviceToken)) return { ok: false, status: 0, reason: "BadDeviceToken", unregistered: true };
  if (!env.APNS_KEY_ID || !env.APNS_PRIVATE_KEY) return { ok: false, status: 0, reason: "MissingApnsKey", unregistered: false };
  try {
    await clientFor(env).send(voipNotification(deviceToken, push, env.APNS_VOIP_TOPIC));
    return { ok: true };
  } catch (error) {
    if (!(error instanceof ApnsError)) return failureBeforeApns(error);
    logUpstreamStatus("APNs", "voip_push", error.statusCode);
    const unregistered = error.statusCode === 410 || error.reason === "Unregistered" || error.reason === "BadDeviceToken";
    return { ok: false, status: error.statusCode, reason: error.reason, unregistered };
  }
}
