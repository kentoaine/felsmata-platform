import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendVoipPush } from "../src/apns";
import type { Env } from "../src/env";
import { callRulesInput, CallScheduler, type CallRulesInput } from "../src/scheduler";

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
    delete: (keys: string | string[]) => Promise.resolve([keys].flat().filter((key) => values.delete(key)).length),
    setAlarm: (at: number) => Promise.resolve(void (alarmAt = at)),
    deleteAlarm: () => Promise.resolve(void (alarmAt = null)),
  };
  const object = new CallScheduler({ storage } as unknown as DurableObjectState, bindings);
  return { object, alarmAt: () => alarmAt };
}

/** 朝 8:01、夜なし、予定なし。テストの開始時刻（12/8 8:00）の 1 分後に朝が来る。 */
function rules(change: Partial<CallRulesInput> = {}) {
  return callRulesInput.parse({
    timeZone: "Asia/Tokyo", morningMinutes: 481, eveningMinutes: null, bedtimeMinutes: 1440, busy: [], checkinAfter: [], ...change,
  });
}

const DAY = 86_400_000;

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
    await object.setRules(rules());
    expect(alarmAt()).toBe(start + 60_000);
    const morning = new Date(start + 60_000).toISOString();
    expect(await object.status()).toEqual({
      device: true, last: null, morning, evening: null,
      next: { at: morning, kind: "morning", test: false },
    });
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toMatchObject({
      morning: new Date(start + 60_000 + DAY).toISOString(),
      last: { at: morning, kind: "morning", test: false, outcome: "sent", status: 200, reason: null },
    });
  });

  it("アプリが開かれなくても、次の日の朝を自分で置いて毎日鳴らす", async () => {
    const fetchMock = apns(200);
    const { object, alarmAt } = scheduler(await env("KEYDAILY00"));
    await object.setDevice(token);
    await object.setRules(rules({ eveningMinutes: 1320 }));
    const rang: string[] = [];
    for (let ring = 0; ring < 9; ring += 1) {
      const at = alarmAt();
      if (at === null) break;
      vi.setSystemTime(at);
      await object.alarm();
      const last = (await object.status()).last;
      if (last) rang.push(`${last.kind} ${new Date(at).toISOString()}`);
      if (last?.kind !== "checkin") await object.answered(last?.kind === "evening" ? "evening" : "morning");
    }
    expect(rang).toEqual([0, 1, 2, 3, 4].flatMap((day) => [
      `morning ${new Date(start + 60_000 + day * DAY).toISOString()}`,
      `evening ${new Date(start + 14 * 3_600_000 + day * DAY).toISOString()}`,
    ]).slice(0, 9));
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it("朝に出なければ 10 分後に 1 回だけ鳴らし直し、出たら鳴らし直さない", async () => {
    apns(200);
    const { object, alarmAt } = scheduler(await env("KEYRETRY00"));
    await object.setDevice(token);
    await object.setRules(rules());
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect((await object.status()).next).toEqual({ at: new Date(start + 660_000).toISOString(), kind: "morning", test: false });
    expect(alarmAt()).toBe(start + 660_000);
    vi.setSystemTime(start + 660_000);
    await object.alarm();
    expect((await object.status()).next?.at).toBe(new Date(start + 60_000 + DAY).toISOString());

    vi.setSystemTime(start + 60_000 + DAY);
    await object.alarm();
    await object.answered("morning");
    expect((await object.status()).next?.at).toBe(new Date(start + 60_000 + 2 * DAY).toISOString());
  });

  it("朝の時刻が予定と重なれば、予定のあとへずらして鳴らす", async () => {
    const { object } = scheduler(await env("KEYSHIFT00"));
    const busy = [{ start: "2026-12-08T07:50:00+09:00", end: "2026-12-08T09:00:00+09:00" }];
    await object.setRules(rules({ busy }));
    expect((await object.status()).morning).toBe(new Date(Date.parse("2026-12-08T09:10:00+09:00")).toISOString());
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

  it("端末が登録されていなければ no_device と記録し、鳴らし直さない", async () => {
    const fetchMock = apns(200);
    const { object } = scheduler(await env("KEYNODEV00"));
    await object.setRules(rules());
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toMatchObject({
      device: false, last: { outcome: "no_device", status: null }, next: { at: new Date(start + 60_000 + DAY).toISOString() },
    });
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

  it("試しの着信は、アプリが規則を送り直しても残り、朝も消さない", async () => {
    const { object, alarmAt } = scheduler(await env("KEYKEEP000"));
    const morning = new Date(start + 120_000).toISOString();
    await object.setRules(rules({ morningMinutes: 482 }));
    const at = await object.ringTest(60);
    expect(at).toBe(new Date(start + 60_000).toISOString());
    await object.setRules(rules({ morningMinutes: 482 }));
    expect(alarmAt()).toBe(start + 60_000);
    expect((await object.status()).next).toEqual({ at, kind: "checkin", test: true });
    apns(200);
    await object.setDevice(token);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect((await object.status()).next).toEqual({ at: morning, kind: "morning", test: false });
    expect(alarmAt()).toBe(start + 120_000);
  });

  it("サインアウトしたら、規則も端末も外して鳴らさない", async () => {
    const { object, alarmAt } = scheduler(await env("KEYCLEAR00"));
    await object.setDevice(token);
    await object.setRules(rules());
    await object.clear();
    expect(alarmAt()).toBeNull();
    expect(await object.status()).toEqual({ device: false, next: null, morning: null, evening: null, last: null });
  });
});
