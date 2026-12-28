import { ApnsClient, ApnsError, Host, Notification, Priority, PushType, SilentNotification } from "@fivesheepco/cloudflare-apns2";
import type { ShortCallKind } from "../brain/call-brain-context";
import type { Env } from "../../env";
import type { CallKind } from "../../models";
import { apnsReason, logUpstreamStatus } from "../../upstream-log";

export interface VoipPush {
  callId: string;
  kind: CallKind | "before_event";
  expiresAt: string;
  shortCallKind?: ShortCallKind;
  actionId?: string;
  taskId?: string;
}

/** status は APNs の HTTP ステータス。APNs に届く前に失敗したときは 0。reason は APNs の理由コードか、こちらで付けた分類名。 */
export type PushResult = { ok: true } | { ok: false; status: number; reason: string; unregistered: boolean };

/** 端末のトークンがどちらの APNs 用か。Debug ビルド（aps-environment=development）は sandbox、TestFlight と App Store は production。 */
export type ApnsEnvironment = "sandbox" | "production";

const HOSTS: Record<ApnsEnvironment, Host> = { sandbox: Host.development, production: Host.production };

const DEVICE_TOKEN = /^[0-9a-f]{64,200}$/i;
const clients = new Map<string, ApnsClient>();

function clientFor(env: Env, environment: ApnsEnvironment): ApnsClient {
  const key = `${env.APNS_TEAM_ID}:${env.APNS_KEY_ID}:${environment}`;
  let client = clients.get(key);
  if (!client) {
    client = new ApnsClient({
      team: env.APNS_TEAM_ID,
      keyId: env.APNS_KEY_ID,
      signingKey: env.APNS_PRIVATE_KEY.replace(/\\n/g, "\n"),
      host: HOSTS[environment],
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
    data: {
      callId: push.callId, kind: push.kind, callerName: "FELSMATA", expiresAt: push.expiresAt,
      shortCallKind: push.shortCallKind, actionId: push.actionId, taskId: push.taskId,
    },
  });
}

type PushResource = "voip_push" | "background_push" | "alert_push";

function pushFailure(resource: PushResource, status: number, reason: string | undefined): PushResult {
  logUpstreamStatus("APNs", resource, status, { reason });
  const unregistered = status === 410 || reason === "Unregistered" || reason === "BadDeviceToken";
  return { ok: false, status, reason: reason ?? "UnknownError", unregistered };
}

async function sendPush(env: Env, environment: ApnsEnvironment, notification: Notification, resource: PushResource): Promise<PushResult> {
  if (!DEVICE_TOKEN.test(notification.deviceToken)) return pushFailure(resource, 0, "BadDeviceToken");
  if (!env.APNS_KEY_ID || !env.APNS_PRIVATE_KEY) return pushFailure(resource, 0, "MissingApnsKey");
  try {
    await clientFor(env, environment).send(notification);
    return { ok: true };
  } catch (error) {
    if (error instanceof ApnsError) return pushFailure(resource, error.statusCode, apnsReason(error.reason));
    return pushFailure(resource, 0, error instanceof DOMException ? "InvalidSigningKey" : "NetworkError");
  }
}

export function sendVoipPush(env: Env, deviceToken: string, environment: ApnsEnvironment, push: VoipPush): Promise<PushResult> {
  return sendPush(env, environment, voipNotification(deviceToken, push, env.APNS_VOIP_TOPIC), "voip_push");
}

/** 同期の合図だけ。端末がオフラインなら配信を持ち越さない。 */
export function sendBackgroundPush(env: Env, deviceToken: string, environment: ApnsEnvironment): Promise<PushResult> {
  return sendPush(env, environment, new SilentNotification(deviceToken, { topic: env.APNS_TOPIC, expiration: 0 }), "background_push");
}

export interface PushDevice {
  token: string;
  canSend?: () => Promise<boolean>;
  environment: ApnsEnvironment;
}

export interface Delivery {
  result: PushResult;
  /** 実際に送った（通った）環境。通ったときは保存して次回から使う。 */
  environment: ApnsEnvironment;
}

/**
 * 登録された環境で送る。APNs が 400 BadDeviceToken と答えたときだけ、もう一方の環境で 1 回送る。
 * 400 は APNs が受け取りを断った確定の応答で、端末には届いていないので、二重に鳴らない。
 * 両方が BadDeviceToken なら最初の失敗を返す。もう一方が別の理由で失敗したときは、その結果をそのまま返す。
 */
async function deliver(device: PushDevice, send: (environment: ApnsEnvironment) => Promise<PushResult>): Promise<Delivery> {
  const attempt = async (environment: ApnsEnvironment): Promise<PushResult> => {
    if (device.canSend && !await device.canSend()) return { ok: false, status: 0, reason: "Cancelled", unregistered: false };
    return send(environment);
  };
  const first = await attempt(device.environment);
  if (first.ok || first.status !== 400 || first.reason !== "BadDeviceToken") return { result: first, environment: device.environment };
  const other = device.environment === "production" ? "sandbox" : "production";
  const second = await attempt(other);
  if (second.ok) return { result: second, environment: other };
  const bothRejected = second.status === 400 && second.reason === "BadDeviceToken";
  return { result: bothRejected ? first : second, environment: device.environment };
}

export function deliverVoipPush(env: Env, device: PushDevice, push: VoipPush): Promise<Delivery> {
  return deliver(device, (environment) => sendVoipPush(env, device.token, environment, push));
}

export function deliverBackgroundPush(env: Env, device: PushDevice): Promise<Delivery> {
  return deliver(device, (environment) => sendBackgroundPush(env, device.token, environment));
}

const alerts = {
  morning: { title: "今日の段取りを決めよう", body: "電話で、何をいつ始めるか相談しよう。" },
  evening: { title: "今日の振り返り", body: "電話で、残った作業を明日以降に置き直そう。" },
  nudge: { title: "始める時刻です", body: "今から始められそう？" },
  intake: { title: "新しい候補が届きました", body: "タスクにするか、電話で一緒に確かめよう。" },
  before_event: { title: "FELSMATA", body: "次の予定の準備を確認しよう。" },
  checkin: { title: "FELSMATA", body: "このあとの計画を確認しよう。" },
  at_risk: { title: "FELSMATA", body: "締切までの進め方を見直そう。" },
  on_track: { title: "FELSMATA", body: "今の計画なら間に合いそうです。" },
};

type CallAlert = keyof typeof alerts | { callKind: "nudge"; actionId: string; taskId: string };

export function deliverCallAlert(env: Env, device: PushDevice, input: CallAlert): Promise<Delivery> {
  const kind = typeof input === "string" ? input : input.callKind;
  const opensCall = kind === "morning" || kind === "evening" || kind === "intake";
  const notification = new Notification(device.token, {
    type: PushType.alert, topic: env.APNS_TOPIC, priority: Priority.immediate, expiration: 0,
    alert: alerts[kind], sound: "default", data: typeof input === "object" ? input : opensCall ? { callKind: kind } : {},
  });
  return deliver(device, (environment) => sendPush(env, environment, notification, "alert_push"));
}
