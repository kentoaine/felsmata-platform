import { ApnsClient, ApnsError, Notification, Priority, PushType } from "@fivesheepco/cloudflare-apns2";
import type { Env } from "./env";
import type { CallKind } from "./models";

export interface VoipPush {
  callId: string;
  kind: CallKind;
  expiresAt: string;
}

export type PushResult = { ok: true } | { ok: false; reason: string; unregistered: boolean };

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

export async function sendVoipPush(env: Env, deviceToken: string, push: VoipPush): Promise<PushResult> {
  if (!DEVICE_TOKEN.test(deviceToken)) return { ok: false, reason: "BadDeviceToken", unregistered: true };
  try {
    await clientFor(env).send(voipNotification(deviceToken, push, env.APNS_VOIP_TOPIC));
    return { ok: true };
  } catch (error) {
    if (error instanceof ApnsError) {
      const unregistered = error.statusCode === 410 || error.reason === "Unregistered" || error.reason === "BadDeviceToken";
      return { ok: false, reason: error.reason, unregistered };
    }
    return { ok: false, reason: "NetworkError", unregistered: false };
  }
}
