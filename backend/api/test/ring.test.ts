import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendVoipPush } from "../src/apns";
import { NUDGE_AFTER_MS } from "../src/call-rules";
import type { Env } from "../src/env";
import { app } from "../src/index";
import { callRulesInput, CallScheduler, type CallRulesInput } from "../src/scheduler";
import { fakeDb, request, userId } from "./group-request";

const token = "ab".repeat(32);
const start = Date.parse("2026-12-08T08:00:00+09:00");
const push = { callId: "c", kind: "evening", expiresAt: "2026-12-08T08:01:00Z" } as const;

async function throwawayKey(): Promise<string> {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  return exportPKCS8(privateKey);
}

function jwtPart(part: string): unknown {
  return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
}

async function env(keyId: string, privateKey?: string): Promise<Env> {
  return {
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
    get: (key: string | string[]) => {
      const result = typeof key === "string" ? values.get(key) : new Map([...values].filter(([name]) => key.includes(name)));
      return Promise.resolve(structuredClone(result));
    },
    put: (key: string | Record<string, unknown>, value?: unknown) => {
      if (typeof key === "string") values.set(key, structuredClone(value));
      else {
        for (const [name, entry] of Object.entries(key)) values.set(name, structuredClone(entry));
      }
      return Promise.resolve();
    },
    delete: (keys: string | string[]) => Promise.resolve([keys].flat().filter((key) => values.delete(key)).length),
    setAlarm: (at: number) => Promise.resolve(void (alarmAt = at)),
    deleteAlarm: () => Promise.resolve(void (alarmAt = null)),
  };
  const transaction = (run: (txn: typeof storage) => Promise<void>) => run(storage);
  const object = new CallScheduler({ storage: { ...storage, transaction } } as unknown as DurableObjectState, bindings);
  return { object, values, alarmAt: () => alarmAt };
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

type Answer = [status: number, reason?: string];

/** 宛先の環境（production / sandbox）ごとに答えを変える。呼ばれた宛先は calls に残る。 */
function apnsByEnvironment(answers: Record<"production" | "sandbox", Answer>) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url) => {
    const [status, reason] = answers[url.startsWith("https://api.sandbox.push.apple.com:443/") ? "sandbox" : "production"];
    return Promise.resolve(reason ? Response.json({ reason }, { status }) : new Response(null, { status }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const hostsOf = (fetchMock: { mock: { calls: [string, RequestInit][] } }) =>
  fetchMock.mock.calls.map(([url]) => new URL(url).hostname);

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
    const result = await sendVoipPush(await env("KEYHEADERS"), token, "production", { ...push, kind: "morning" });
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

  it.each(["InvalidProviderToken", "BadEnvironmentKeyIdInToken"])("APNs が鍵を拒んだら、理由 %s を返してログに残す", async (reason) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    apns(403, reason);
    const result = await sendVoipPush(await env("KEYREJECT0"), token, "production", push);
    expect(result).toEqual({ ok: false, status: 403, reason, unregistered: false });
    expect(log.mock.calls).toEqual([["APNs", "voip_push", 403, { reason }]]);
  });

  it.each([token, push.callId, "KEYPRIVATE", "private reason", "r".repeat(65)])(
    "APNs が理由に識別子や自由文を返しても、記録やログには含めない (%#)", async (reason) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      apns(400, reason);
      const result = await sendVoipPush(await env("KEYPRIVATE"), token, "production", push);
      expect(result).toMatchObject({ ok: false, status: 400, reason: "UnknownError" });
      expect(log.mock.calls).toEqual([["APNs", "voip_push", 400]]);
    });

  it("鍵が PEM として読めないときは、APNs に送らず InvalidSigningKey にする", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchMock = apns(200);
    const result = await sendVoipPush(await env("KEYBROKEN0", "AuthKey"), token, "production", push);
    expect(result).toEqual({ ok: false, status: 0, reason: "InvalidSigningKey", unregistered: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([["APNs", "voip_push", 0, { reason: "InvalidSigningKey" }]]);
  });

  it("鍵の不足・無効な端末・通信の失敗は分類名だけを残す", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await sendVoipPush(await env("", "x"), token, "production", push)).toMatchObject({ status: 0, reason: "MissingApnsKey" });
    const bindings = await env("KEYOFFLINE");
    expect(await sendVoipPush(bindings, "short-token", "production", push)).toMatchObject({ status: 0, reason: "BadDeviceToken" });
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError(`fetch failed for ${token}`)));
    expect(await sendVoipPush(bindings, token, "production", push)).toMatchObject({ status: 0, reason: "NetworkError" });
    expect(log.mock.calls).toEqual([
      ["APNs", "voip_push", 0, { reason: "MissingApnsKey" }],
      ["APNs", "voip_push", 0, { reason: "BadDeviceToken" }],
      ["APNs", "voip_push", 0, { reason: "NetworkError" }],
    ]);
  });
});

describe("VoIP プッシュの宛先", () => {
  it("sandbox のトークンは sandbox の APNs に送る", async () => {
    const fetchMock = apns(200);
    expect(await sendVoipPush(await env("KEYSANDBOX"), token, "sandbox", push)).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`https://api.sandbox.push.apple.com:443/3/device/${token}`);
  });
});

it("通知からのタスク追加を再送しても同じ行を返す", async () => {
  vi.useRealTimers();
  const externalId = `event-end-${crypto.randomUUID()}`;
  const task = { id: crypto.randomUUID(), title: "確認", source: "manual", goal: "", load: "normal", status: "open",
    category_id: null, created_at: new Date().toISOString(), completed_at: null, due_at: null,
    decompose_failed: false, fm_task_steps: [], fm_task_phases: [] };
  const db = fakeDb([task]);
  const response = await request("POST", "/v1/tasks", { title: task.title, externalId });
  expect(await response.json()).toEqual(task);
  expect(db).toHaveBeenCalledOnce();
  expect(db.mock.calls[0]?.[0].searchParams.get("external_id")).toBe(`eq.${externalId}`);
});

it("PUT /v1/calls/schedule は合意を含む保存後の着信だけを時刻順に返す", async () => {
  vi.useRealTimers();
  const now = Date.now();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  fakeDb([{ planned_at: at(15) }]);
  const { object } = scheduler(await env("SCHEDULE"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const response = await request("PUT", "/v1/calls/schedule", {
    ...rules({ morningMinutes: null }), checkinAfter: [at(60), at(80), at(200)],
    busy: [{ start: at(205), end: at(250) }],
  }, { bindings });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ calls: [{ at: at(20), kind: "nudge" }, { at: at(70), kind: "checkin" }] });
});

describe("PUT /v1/devices/voip の環境", () => {
  const path = "/v1/devices/voip";

  beforeEach(() => {
    vi.useRealTimers();
    fakeDb();
  });

  async function register(body: Record<string, unknown>) {
    const state = scheduler(await env("KEYREGISTER"));
    const bindings = { CALL_SCHEDULER: { idFromName: (name: string) => name, get: () => state.object } };
    const response = await request("PUT", path, body, { bindings });
    return { ...state, response };
  }

  it("environment を省くと production で保存する", async () => {
    const { response, values } = await register({ token });
    expect(response.status).toBe(204);
    expect(values.get("voipEnvironment")).toBe("production");
  });

  it("environment: sandbox を保存し、状態に出す", async () => {
    const { response, values, object } = await register({ token, environment: "sandbox" });
    expect(response.status).toBe(204);
    expect(values.get("voipEnvironment")).toBe("sandbox");
    expect(await object.status()).toMatchObject({ device: true, deviceEnvironment: "sandbox" });
  });

  it("不正な environment は 400 で、何も保存しない", async () => {
    const { response, values } = await register({ token, environment: "dev" });
    expect(response.status).toBe(400);
    expect(values.size).toBe(0);
  });
});

describe("DELETE /v1/devices/voip", () => {
  const path = "/v1/devices/voip";

  beforeEach(() => {
    vi.useRealTimers();
    fakeDb();
  });

  async function deviceRoutes() {
    const state = scheduler(await env("KEYREMOVE0"));
    const bindings = { CALL_SCHEDULER: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        expect(name).toBe(userId);
        return state.object;
      },
    } };
    const send = (method: "PUT" | "DELETE", value: string) => request(method, path, { token: value }, { bindings });
    return { ...state, send };
  }

  it("一致すれば端末と登録時刻を消し、規則・予定・アラーム・送信記録を残す", async () => {
    const { object, values, alarmAt, send } = await deviceRoutes();
    await object.ringTest(0);
    await object.alarm();
    await object.setRules(rules());
    const kept = new Map(values);
    const nextAlarm = alarmAt();
    expect((await send("PUT", token)).status).toBe(204);
    expect(values.has("deviceRegisteredAt")).toBe(true);
    const response = await send("DELETE", token.toUpperCase());
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(values).toEqual(kept);
    expect(alarmAt()).toBe(nextAlarm);
  });

  it("古いトークンの解除が遅れても再登録した端末を残す", async () => {
    const { values, send } = await deviceRoutes();
    expect((await send("PUT", token)).status).toBe(204);
    expect((await send("PUT", "cd".repeat(100))).status).toBe(204);
    const kept = new Map(values);
    expect((await send("DELETE", token)).status).toBe(204);
    expect(values).toEqual(kept);
  });

  it("端末がないときも204を返す", async () => {
    const { values, send } = await deviceRoutes();
    expect((await send("DELETE", token)).status).toBe(204);
    expect(values.size).toBe(0);
  });

  it.each(["a".repeat(63), "a".repeat(201), "g".repeat(64)])("不正なトークンを応答に含めず400を返す (%#)", async (invalid) => {
    const { send } = await deviceRoutes();
    const response = await send("DELETE", invalid);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(invalid);
  });

  it("認証がなければ401を返す", async () => {
    const response = await app.request(path, {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    });
    expect(response.status).toBe(401);
  });
});

describe("CallScheduler", () => {
  it("規則を送り直すと、避ける帯の鳴らし直しと約束後の電話も消える", async () => {
    apns(200);
    const { object } = scheduler(await env("AVOID"));
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    await object.setDevice(token, "production");
    await object.setRules(rules());
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    await object.setAgreed([start + 12 * 60_000]);
    expect((await object.scheduled()).slice(0, 2)).toEqual([{ kind: "morning", at: at(11) }, { kind: "nudge", at: at(17) }]);
    await object.setRules(rules({ avoidCalls: [{ start: at(10), end: at(30) }] }));
    expect(await object.scheduled()).toEqual([{ at: at(1441), kind: "morning" }]);
  });

  it("アラームの到着が遅れて避ける帯に入ったら送信しない", async () => {
    const push = apns(200);
    const { object } = scheduler(await env("DELAY"));
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    await object.setDevice(token, "production");
    await object.setRules(rules({ morningMinutes: null, avoidCalls: [{ start: at(10), end: at(60) }] }));
    await object.setAgreed([start]);
    expect(await object.scheduled()).toEqual([{ kind: "nudge", at: at(5) }]);
    vi.setSystemTime(start + 10 * 60_000);
    await object.alarm();
    expect(push).not.toHaveBeenCalled();
  });

  it("時刻が来たら送り、結果を直近の記録として返す", async () => {
    apns(200);
    const { object, alarmAt } = scheduler(await env("KEYSENT000"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    expect(alarmAt()).toBe(start + 60_000);
    const morning = new Date(start + 60_000).toISOString();
    expect(await object.status()).toEqual({
      device: true, deviceRegisteredAt: new Date(start).toISOString(), deviceEnvironment: "production", last: null, rings: [], morning, evening: null,
      next: { at: morning, kind: "morning", test: false },
    });
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    const record = { at: morning, kind: "morning", test: false, outcome: "sent", status: 200, reason: null };
    expect(await object.status()).toMatchObject({
      morning: new Date(start + 60_000 + DAY).toISOString(),
      last: record, rings: [record],
    });
  });

  it("古い形式の lastRing は初回の追記後も履歴に残す", async () => {
    const { object, values } = scheduler(await env("KEYLEGACY0"));
    const previous = { at: new Date(start - DAY).toISOString(), kind: "evening", test: false, outcome: "sent", status: 200, reason: null };
    values.set("lastRing", previous);
    values.set("voipToken", token);
    expect(await object.status()).toMatchObject({ device: true, deviceRegisteredAt: null, last: previous, rings: [previous] });
    apns(200);
    const at = await object.ringTest(60);
    vi.setSystemTime(Date.parse(at));
    await object.alarm();
    const recent = { at, kind: "checkin", test: true, outcome: "sent", status: 200, reason: null };
    expect(await object.status()).toMatchObject({ last: recent, rings: [recent, previous] });
    expect(values.get("rings")).toEqual([previous, recent]);
  });

  it("古い記録から捨てて10件を保存し、新しい順に返す", async () => {
    const { object, values } = scheduler(await env("KEYHISTORY"));
    const attempts = [];
    for (let i = 0; i < 12; i++) {
      const at = await object.ringTest(60);
      vi.setSystemTime(Date.parse(at));
      await object.alarm();
      attempts.push({ at, kind: "checkin", test: true, outcome: "no_device", status: null, reason: null });
    }
    expect(values.get("rings")).toEqual(attempts.slice(-10));
    expect(values.has("lastRing")).toBe(false);
    const status = await object.status();
    expect(status.rings).toEqual(attempts.slice(-10).reverse());
    expect(status.last).toEqual(attempts.at(-1));
  });

  it("アプリが開かれなくても、次の日の朝を自分で置いて毎日鳴らす", async () => {
    const fetchMock = apns(200);
    const { object, alarmAt } = scheduler(await env("KEYDAILY00"));
    await object.setDevice(token, "production");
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
    await object.setDevice(token, "production");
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

  it.each([
    { kind: "morning", at: start + 60_000, morningMinutes: 481, eveningMinutes: null },
    { kind: "evening", at: start + 14 * 3_600_000, morningMinutes: null, eveningMinutes: 1320 },
  ])("$kind は APNs が拒否した日は鳴らし直さず、送信できた日だけ10分後に鳴らし直す", async ({ kind, at, morningMinutes, eveningMinutes }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apns(403, "InvalidProviderToken");
    const { object, alarmAt } = scheduler(await env("KEYANCHORS"));
    await object.setDevice(token, "production");
    await object.setRules(rules({ morningMinutes, eveningMinutes }));
    vi.setSystemTime(at);
    await object.alarm();
    expect((await object.status()).last).toMatchObject({ kind, outcome: "failed", status: 403 });
    expect(alarmAt()).toBe(at + DAY);

    apns(200);
    vi.setSystemTime(at + DAY);
    await object.alarm();
    expect((await object.status()).last).toMatchObject({ kind, outcome: "sent" });
    expect(alarmAt()).toBe(at + DAY + 10 * 60_000);
  });

  it.each([
    { status: 0, reason: "NetworkError" },
    { status: 429, reason: "TooManyRequests" },
    { status: 503, reason: "ServiceUnavailable" },
  ])("夜の着信が $reason なら10分後に鳴らし直し、再び失敗しても翌日まで鳴らさない", async ({ status, reason }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    if (status === 0) vi.stubGlobal("fetch", () => Promise.reject(new TypeError("fetch failed")));
    else apns(status, reason);
    const { object, alarmAt } = scheduler(await env("KEYRETRYPM"));
    await object.setDevice(token, "production");
    await object.setRules(rules({ morningMinutes: null, eveningMinutes: 1320 }));
    const at = start + 14 * 3_600_000;
    vi.setSystemTime(at);
    await object.alarm();
    const failure = { kind: "evening", outcome: "failed", status, reason };
    expect((await object.status()).last).toMatchObject(failure);
    const retryAt = at + 10 * 60_000;
    expect(alarmAt()).toBe(retryAt);

    vi.setSystemTime(retryAt);
    await object.alarm();
    expect((await object.status()).last).toMatchObject({ ...failure, at: new Date(retryAt).toISOString() });
    expect(alarmAt()).toBe(at + DAY);
  });

  it.each([
    { status: 410, reason: "Unregistered" },
    { status: 503, reason: "BadDeviceToken" },
    { status: 0, reason: "MissingApnsKey" },
  ])("朝の着信が $status $reason なら翌日まで鳴らさない", async ({ status, reason }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bindings = status === 0 ? await env("", "x") : await env("KEYNORETRY");
    if (status !== 0) apns(status, reason);
    const { object, alarmAt } = scheduler(bindings);
    await object.setDevice(token, "production");
    await object.setRules(rules());
    const at = start + 60_000;
    vi.setSystemTime(at);
    await object.alarm();
    expect((await object.status()).last).toMatchObject({ kind: "morning", outcome: "failed", status, reason });
    expect(alarmAt()).toBe(at + DAY);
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
    await object.setDevice(token, "production");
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
      device: false, deviceRegisteredAt: null, last: { outcome: "no_device", status: null },
      next: { at: new Date(start + 60_000 + DAY).toISOString() },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("410 で登録時刻を消し、再登録した時刻を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apns(410, "Unregistered");
    const { object } = scheduler(await env("KEYGONE000"));
    await object.setDevice(token, "production");
    await object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(await object.status()).toMatchObject({
      device: false, deviceRegisteredAt: null, last: { outcome: "failed", status: 410, reason: "Unregistered" },
    });
    await object.setDevice(token, "production");
    expect(await object.status()).toMatchObject({ device: true, deviceRegisteredAt: new Date(start + 60_000).toISOString() });
  });

  it.each([
    { kind: "同じ", renewed: token, registeredAt: start + 61_000 },
    { kind: "別の", renewed: "cd".repeat(32), registeredAt: start + 60_000 },
  ])("送信中に $kind トークンを登録し直した場合、前の送信への410で消さない", async ({ renewed, registeredAt }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { object } = scheduler(await env("KEYREPLACE"));
    await object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    await object.setDevice(token, "production");
    apns(410).mockImplementationOnce(async () => {
      vi.setSystemTime(registeredAt);
      await object.setDevice(renewed, "production");
      return Response.json({ reason: "Unregistered" }, { status: 410 });
    });
    await object.alarm();
    expect(await object.status()).toMatchObject({
      device: true, deviceRegisteredAt: new Date(registeredAt).toISOString(), last: { status: 410 },
    });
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
    await object.setDevice(token, "production");
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect((await object.status()).next).toEqual({ at: morning, kind: "morning", test: false });
    expect(alarmAt()).toBe(start + 120_000);
  });

  it("サインアウトしたら、規則も端末も外して鳴らさない", async () => {
    const { object, alarmAt } = scheduler(await env("KEYCLEAR00"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    await object.clear();
    expect(alarmAt()).toBeNull();
    expect(await object.status()).toEqual({
      device: false, deviceRegisteredAt: null, deviceEnvironment: null, next: null, morning: null, evening: null, last: null, rings: [],
    });
  });
});

describe("CallScheduler の取りかかりの電話", () => {
  const minute = 60_000;
  const hour = 60 * minute;
  const first = start + NUDGE_AFTER_MS;
  const later = start + 2 * hour;
  const midnight = Date.parse("2026-12-09T00:00:00+09:00");
  const schedule = rules({ morningMinutes: null });
  const dailyStarts = (from: number) => [from, from + hour, from + 2 * hour];
  const today = dailyStarts(start);
  const extra = start + 4 * hour;

  async function sendNudges({ object, alarmAt }: ReturnType<typeof scheduler>, starts: number[]) {
    for (const agreed of starts) {
      const at = agreed + NUDGE_AFTER_MS;
      expect(alarmAt()).toBe(at);
      vi.setSystemTime(at);
      await object.alarm();
      expect((await object.status()).last).toMatchObject({
        at: new Date(at).toISOString(), kind: "nudge", test: false, outcome: "sent",
      });
    }
  }

  it("合意の後に避ける帯が届いたら外し、次の約束も集中を始めたら消す", async () => {
    const { object, alarmAt } = scheduler(await env("KEYNUDGE01"));
    await object.setRules(schedule);
    await object.setAgreed([start, later]);
    expect(alarmAt()).toBe(first);
    const busy = [{ start: "2026-12-08T08:00:00+09:00", end: "2026-12-08T08:20:00+09:00" }];
    await object.setRules(rules({ morningMinutes: null, busy }));
    expect(alarmAt()).toBe(later + NUDGE_AFTER_MS);
    vi.setSystemTime(later - 30 * minute);
    await object.focusStarted(Date.now());
    expect(alarmAt()).toBeNull();
    expect((await object.status()).next).toBeNull();
  });

  it("集中で最初の電話が消えれば同日の次の合意を候補に残す", async () => {
    const { object, alarmAt } = scheduler(await env("KEYNUDGE02"));
    await object.setRules(schedule);
    await object.setAgreed([later, start]);
    await object.focusStarted(start);
    expect(alarmAt()).toBe(later + NUDGE_AFTER_MS);
  });

  it("上限まで送信した記録が直近10件から消えても同日中は鳴らさず、現地の翌日0時にまた鳴らす", async () => {
    const fetchMock = apns(200);
    const state = scheduler(await env("KEYNUDGE03"));
    const { object, alarmAt } = state;
    const beforeMidnight = midnight - NUDGE_AFTER_MS;
    const agreed = [...today, extra, beforeMidnight, start + DAY];
    await object.setDevice(token, "production");
    await object.setRules(schedule);
    await object.setAgreed(agreed);
    await sendNudges(state, today);
    expect(alarmAt()).toBe(midnight);
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(Date.parse(await object.ringTest(60)));
      await object.alarm();
    }
    const { rings } = await object.status();
    expect(rings).toHaveLength(10);
    expect(rings.every((ring) => ring.test)).toBe(true);
    await object.setRules(schedule);
    await object.setAgreed(agreed);
    expect(alarmAt()).toBe(midnight);
    await sendNudges(state, [beforeMidnight]);
    expect(fetchMock).toHaveBeenCalledTimes(today.length + rings.length + 1);
    expect(alarmAt()).toBe(first + DAY);
  });

  it("日付をまたいで遅れた着信は実際に送った日の分に数える", async () => {
    const fetchMock = apns(200);
    const state = scheduler(await env("KEYNUDGE07"));
    const { object, alarmAt } = state;
    const tomorrow = dailyStarts(start + DAY);
    await object.setDevice(token, "production");
    await object.setRules(schedule);
    await object.setAgreed([midnight - NUDGE_AFTER_MS - minute, ...tomorrow]);
    expect(alarmAt()).toBe(midnight - minute);
    vi.setSystemTime(midnight + minute);
    await object.alarm();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await sendNudges(state, tomorrow.slice(0, -1));
    expect(alarmAt()).toBeNull();
  });

  it("規則が届く前は環境のタイムゾーンを使い、届いた後は送信済みの時刻も利用者の現地日付で数え直す", async () => {
    apns(200);
    const state = scheduler({ ...await env("KEYNUDGE08"), TIME_ZONE: "UTC" });
    const { object, alarmAt } = state;
    await object.setDevice(token, "production");
    await object.setAgreed([...today, extra]);
    await sendNudges(state, today);
    expect(alarmAt()).toBe(extra + NUDGE_AFTER_MS);
    await object.setRules(schedule);
    expect(alarmAt()).toBeNull();
  });

  it("夏時間の終了で25時間ある日も、最初の送信から24時間後に上限を解除しない", async () => {
    apns(200);
    const state = scheduler(await env("KEYNUDGE09"));
    const { object, alarmAt } = state;
    const early = Date.parse("2026-11-01T00:01:00-04:00");
    const late = Date.parse("2026-11-01T23:35:00-05:00");
    const starts = dailyStarts(early);
    vi.setSystemTime(early);
    await object.setDevice(token, "production");
    await object.setRules(rules({ timeZone: "America/New_York", morningMinutes: null }));
    await object.setAgreed(starts);
    await sendNudges(state, starts);
    vi.setSystemTime(late);
    await object.setAgreed([late]);
    expect(alarmAt()).toBeNull();
  });

  it("遅れたアラームが予定の余白に入ったら送信せず、同日の次の合意を残す", async () => {
    const fetchMock = apns(200);
    const { object, alarmAt } = scheduler(await env("KEYNUDGE04"));
    const busy = [{ start: "2026-12-08T08:20:00+09:00", end: "2026-12-08T09:00:00+09:00" }];
    await object.setDevice(token, "production");
    await object.setRules(rules({ morningMinutes: null, busy }));
    await object.setAgreed([start, later]);
    expect(alarmAt()).toBe(first);
    vi.setSystemTime(first + 6 * minute);
    await object.alarm();
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await object.status()).last).toBeNull();
    expect(alarmAt()).toBe(later + NUDGE_AFTER_MS);
  });

  it("旧形式の履歴で同日の上限に達していれば、すでに保存済みの電話も鳴らさない", async () => {
    const fetchMock = apns(200);
    const { object, values, alarmAt } = scheduler(await env("KEYNUDGE05"));
    await object.setDevice(token, "production");
    await object.setRules(schedule);
    await object.setAgreed([start, later]);
    values.set("rings", dailyStarts(start - 4 * hour).map((at) => ({
      at: new Date(at).toISOString(), kind: "nudge", test: false, outcome: "sent", status: 200, reason: null,
    })));
    vi.setSystemTime(first);
    await object.alarm();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alarmAt()).toBeNull();
  });

  it("試しの電話、端末未登録、APNs が拒否した送信は上限に数えない", async () => {
    const state = scheduler(await env("KEYNUDGE06"));
    const { object, values, alarmAt } = state;
    const remaining = dailyStarts(later + hour);
    values.set("rings", [{ at: new Date(start - minute).toISOString(), kind: "nudge", test: true, outcome: "sent", status: 200, reason: null }]);
    await object.setRules(schedule);
    await object.setAgreed([start, later, ...remaining]);
    expect(alarmAt()).toBe(first);
    vi.setSystemTime(first);
    await object.alarm();
    expect((await object.status()).last?.outcome).toBe("no_device");
    expect(alarmAt()).toBe(later + NUDGE_AFTER_MS);
    await object.setDevice(token, "production");
    apns(403, "InvalidProviderToken");
    vi.setSystemTime(later + NUDGE_AFTER_MS);
    await object.alarm();
    expect((await object.status()).last?.outcome).toBe("failed");
    apns(200);
    await sendNudges(state, remaining);
    expect(alarmAt()).toBeNull();
  });
});

describe("CallScheduler の APNs 環境", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  async function ringOnce(environment: "sandbox" | "production", key: string) {
    const state = scheduler(await env(key));
    await state.object.setDevice(token, environment);
    await state.object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    return state;
  }

  it("sandbox で登録した端末には、sandbox にだけ 1 回送る", async () => {
    const fetchMock = apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [200] });
    const { object } = await ringOnce("sandbox", "KEYENVSAND");
    await object.alarm();
    expect(hostsOf(fetchMock)).toEqual(["api.sandbox.push.apple.com"]);
    expect(await object.status()).toMatchObject({ deviceEnvironment: "sandbox", last: { outcome: "sent" } });
  });

  it("環境を持たない古い登録は production に送る", async () => {
    const fetchMock = apnsByEnvironment({ production: [200], sandbox: [400, "BadDeviceToken"] });
    const { object, values } = scheduler(await env("KEYENVOLD0"));
    values.set("voipToken", token);
    values.set("deviceRegisteredAt", new Date(start).toISOString());
    await object.ringTest(60);
    vi.setSystemTime(start + 60_000);
    await object.alarm();
    expect(hostsOf(fetchMock)).toEqual(["api.push.apple.com"]);
    expect(await object.status()).toMatchObject({ deviceEnvironment: "production", last: { outcome: "sent" } });
  });

  it("production が BadDeviceToken で sandbox が通れば、端末を残して sandbox を覚える", async () => {
    const fetchMock = apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [200] });
    const { object } = await ringOnce("production", "KEYENVFALL");
    await object.alarm();
    expect(hostsOf(fetchMock)).toEqual(["api.push.apple.com", "api.sandbox.push.apple.com"]);
    expect(await object.status()).toMatchObject({ device: true, deviceEnvironment: "sandbox", last: { outcome: "sent", status: 200 } });

    await object.ringTest(60);
    vi.setSystemTime(start + 120_000);
    await object.alarm();
    expect(hostsOf(fetchMock).slice(2)).toEqual(["api.sandbox.push.apple.com"]);
  });

  it("両方の環境で BadDeviceToken なら端末を消し、最初の失敗を記録する", async () => {
    const fetchMock = apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [400, "BadDeviceToken"] });
    const { object } = await ringOnce("production", "KEYENVBOTH");
    await object.alarm();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await object.status()).toMatchObject({
      device: false, deviceEnvironment: null, last: { outcome: "failed", status: 400, reason: "BadDeviceToken" },
    });
  });

  it("もう一方が 403 BadEnvironmentKeyIdInToken なら端末を残し、その失敗を記録する（鳴らし直さない）", async () => {
    apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [403, "BadEnvironmentKeyIdInToken"] });
    const { object, alarmAt } = scheduler(await env("KEYENVOTHER"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    const at = start + 60_000;
    vi.setSystemTime(at);
    await object.alarm();
    expect(await object.status()).toMatchObject({
      device: true, deviceEnvironment: "production", last: { outcome: "failed", status: 403, reason: "BadEnvironmentKeyIdInToken" },
    });
    expect(alarmAt()).toBe(at + DAY);
  });

  it.each<[string, () => void]>([
    ["通信失敗", () => apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [200] }).mockImplementation((url) => url.includes("sandbox")
      ? Promise.reject(new TypeError("fetch failed"))
      : Promise.resolve(Response.json({ reason: "BadDeviceToken" }, { status: 400 })))],
    ["503", () => apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [503, "ServiceUnavailable"] })],
  ])("もう一方が %s なら端末を残し、その失敗を記録して10分後に鳴らし直す", async (_name, arrange) => {
    arrange();
    const { object, alarmAt } = scheduler(await env("KEYENVTRANS"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    const at = start + 60_000;
    vi.setSystemTime(at);
    await object.alarm();
    const status = await object.status();
    expect(status).toMatchObject({ device: true, deviceEnvironment: "production", last: { outcome: "failed" } });
    expect(status.last?.reason).not.toBe("BadDeviceToken");
    expect(alarmAt()).toBe(at + 10 * 60_000);
  });

  it("もう一方が 410 なら端末を消し、410 を記録する", async () => {
    apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [410, "Unregistered"] });
    const { object } = await ringOnce("production", "KEYENV410B");
    await object.alarm();
    expect(await object.status()).toMatchObject({ device: false, last: { outcome: "failed", status: 410, reason: "Unregistered" } });
  });

  it("sandbox で登録した端末が sandbox で BadDeviceToken なら、production で送って production を覚える", async () => {
    const fetchMock = apnsByEnvironment({ production: [200], sandbox: [400, "BadDeviceToken"] });
    const { object } = await ringOnce("sandbox", "KEYENVREV00");
    await object.alarm();
    expect(hostsOf(fetchMock)).toEqual(["api.sandbox.push.apple.com", "api.push.apple.com"]);
    expect(await object.status()).toMatchObject({ device: true, deviceEnvironment: "production", last: { outcome: "sent" } });
  });

  it("送信中に届いた試しの着信は、アラームの書き戻しで消えない", async () => {
    const { object } = await ringOnce("production", "KEYENVTEST0");
    const fetchMock = apnsByEnvironment({ production: [200], sandbox: [200] });
    fetchMock.mockImplementation(async () => {
      await object.ringTest(60);
      return new Response(null, { status: 200 });
    });
    await object.alarm();
    expect((await object.status()).next).toMatchObject({ kind: "checkin", test: true });
  });

  it.each<[number, string]>([[403, "InvalidProviderToken"], [410, "Unregistered"], [503, "ServiceUnavailable"]])(
    "%i では別の環境を試さない", async (status, reason) => {
      const fetchMock = apnsByEnvironment({ production: [status, reason], sandbox: [200] });
      const { object } = await ringOnce("production", "KEYENVONCE0");
      await object.alarm();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

  it("別の環境へ送っている間に登録し直されたら、覚えた環境で上書きしない", async () => {
    const { object } = await ringOnce("production", "KEYENVRACE0");
    const fetchMock = apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [200] });
    fetchMock.mockImplementation(async (url) => {
      if (!url.includes("sandbox")) return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
      vi.setSystemTime(start + 61_000);
      await object.setDevice(token, "production");
      return new Response(null, { status: 200 });
    });
    await object.alarm();
    expect(await object.status()).toMatchObject({ device: true, deviceEnvironment: "production" });
  });

  it("朝の着信が別の環境で通ったときも、10分後の鳴らし直しを置く", async () => {
    apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [200] });
    const { object, alarmAt } = scheduler(await env("KEYENVMORN0"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    const at = start + 60_000;
    vi.setSystemTime(at);
    await object.alarm();
    expect((await object.status()).last).toMatchObject({ kind: "morning", outcome: "sent" });
    expect(alarmAt()).toBe(at + 10 * 60_000);
  });
});
