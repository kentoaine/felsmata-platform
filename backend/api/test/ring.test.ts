import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendVoipPush } from "../src/apns";
import type { Env } from "../src/env";
import { CallScheduler } from "../src/scheduler";

const token = "ab".repeat(32);
const start = Date.parse("2026-12-08T08:00:00+09:00");
const push = { callId: "c", kind: "evening", expiresAt: "2026-12-08T08:01:00Z" } as const;

async function throwawayKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]) as CryptoKeyPair;
  const bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey) as ArrayBuffer);
  return ["-----BEGIN PRIVATE KEY-----", btoa(String.fromCharCode(...bytes)), "-----END PRIVATE KEY-----", ""].join("\n");
}

function jwtPart(part: string): unknown {
  return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
}

async function env(keyId: string, privateKey?: string): Promise<Env> {
  return {
    APNS_HOST: "api.push.apple.com",
    APNS_VOIP_TOPIC: "com.felsmata.app.voip",
    APNS_TEAM_ID: "TEAM000000",
    APNS_KEY_ID: keyId,
    APNS_PRIVATE_KEY: privateKey ?? await throwawayKey(),
  } as Env;
}

function scheduler(bindings: Env) {
  const values = new Map<string, unknown>();
  let alarmAt: number | null = null;
  const storage = {
    get: (key: string) => Promise.resolve(values.get(key)),
    put: (key: string, value: unknown) => Promise.resolve(void values.set(key, value)),
    delete: (key: string) => Promise.resolve(values.delete(key)),
    setAlarm: (at: number) => Promise.resolve(void (alarmAt = at)),
    deleteAlarm: () => Promise.resolve(void (alarmAt = null)),
  };
  const object = new CallScheduler({ storage } as unknown as DurableObjectState, bindings);
  return { object, alarmAt: () => alarmAt };
}

function apns(status: number, reason?: string) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    () => Promise.resolve(reason ? Response.json({ reason }, { status }) : new Response(null, { status })));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VoIP プッシュの送信", () => {
  it("Apple の決まりどおりのヘッダと宛先で送る", async () => {
    const fetchMock = apns(200);
    const result = await sendVoipPush(await env("KEYHEADERS"), token, { ...push, kind: "morning" });
    expect(result).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] ?? ["", {}];
    const headers = new Headers(init.headers);
    expect(url).toBe(`https://api.push.apple.com:443/3/device/${token}`);
    expect(headers.get("apns-push-type")).toBe("voip");
    expect(headers.get("apns-topic")).toBe("com.felsmata.app.voip");
    expect(headers.get("apns-expiration")).toBe("0");
    expect(headers.get("apns-priority")).toBeNull();
    const [head, claims] = (headers.get("authorization") ?? "").replace("bearer ", "").split(".")
      .slice(0, 2).map(jwtPart);
    expect(head).toMatchObject({ alg: "ES256", kid: "KEYHEADERS" });
    expect(claims).toMatchObject({ iss: "TEAM000000", iat: start / 1000 });
    expect(JSON.parse(init.body as string)).toEqual({ aps: {}, callId: "c", kind: "morning", callerName: "FELSMATA", expiresAt: push.expiresAt });
  });

  it("APNs が鍵を拒んだら、ステータスと理由コードを返してログに残す", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    apns(403, "InvalidProviderToken");
    const result = await sendVoipPush(await env("KEYREJECT0"), token, push);
    expect(result).toEqual({ ok: false, status: 403, reason: "InvalidProviderToken", unregistered: false });
    expect(log.mock.calls).toEqual([["APNs", "voip_push", 403]]);
  });

  it("鍵が PEM として読めないときは、APNs に送らず InvalidSigningKey にする", async () => {
    const fetchMock = apns(200);
    const result = await sendVoipPush(await env("KEYBROKEN0", "AuthKey"), token, push);
    expect(result).toEqual({ ok: false, status: 0, reason: "InvalidSigningKey", unregistered: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("鍵が入っていないときは MissingApnsKey、通信できないときは NetworkError にする", async () => {
    expect(await sendVoipPush(await env("", "x"), token, push)).toMatchObject({ status: 0, reason: "MissingApnsKey" });
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));
    expect(await sendVoipPush(await env("KEYOFFLINE"), token, push)).toMatchObject({ status: 0, reason: "NetworkError" });
  });
});

describe("CallScheduler", () => {
  it("時刻が来たら送り、結果を直近の記録として返す", async () => {
    apns(200);
    const { object, alarmAt } = scheduler(await env("KEYSENT000"));
    await object.setDevice(token);
    await object.setCalls([{ at: new Date(start + 60_000).toISOString(), kind: "morning" }]);
    expect(alarmAt()).toBe(start + 60_000);
    expect(await object.status()).toEqual({
      device: true, last: null,
      next: { at: new Date(start + 60_000).toISOString(), kind: "morning", test: false },
    });
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toEqual({
      device: true, next: null,
      last: { at: new Date(start + 60_000).toISOString(), kind: "morning", test: false, outcome: "sent", status: 200, reason: null },
    });
    expect(alarmAt()).toBeNull();
  });

  it("送信の失敗を記録に残す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apns(403, "InvalidProviderToken");
    const { object } = scheduler(await env("KEYFAILED0"));
    await object.setDevice(token);
    await object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toMatchObject({
      device: true,
      last: { test: true, outcome: "failed", status: 403, reason: "InvalidProviderToken" },
    });
  });

  it("端末が登録されていなければ no_device と記録する", async () => {
    const fetchMock = apns(200);
    const { object } = scheduler(await env("KEYNODEV00"));
    await object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toMatchObject({ device: false, last: { outcome: "no_device", status: null } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("APNs が端末のトークンを無効と答えたら、トークンを捨てる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apns(410, "Unregistered");
    const { object } = scheduler(await env("KEYGONE000"));
    await object.setDevice(token);
    await object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toMatchObject({ device: false, last: { outcome: "failed", status: 410, reason: "Unregistered" } });
  });

  it("試しの着信は、アプリが予定を送り直しても残り、予定も消さない", async () => {
    const { object, alarmAt } = scheduler(await env("KEYKEEP000"));
    const evening = new Date(start + 3_600_000).toISOString();
    await object.setCalls([{ at: evening, kind: "evening" }]);
    const at = await object.ringTest(60);
    expect(at).toBe(new Date(start + 60_000).toISOString());
    await object.setCalls([{ at: evening, kind: "evening" }]);
    expect(alarmAt()).toBe(start + 60_000);
    expect((await object.status()).next).toEqual({ at, kind: "checkin", test: true });
    apns(200);
    await object.setDevice(token);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect((await object.status()).next).toEqual({ at: evening, kind: "evening", test: false });
    expect(alarmAt()).toBe(start + 3_600_000);
  });
});
