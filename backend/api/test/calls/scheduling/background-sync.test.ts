import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as pushes from "../../../src/calls/scheduling/apns";
import { callRulesInput } from "../../../src/calls/scheduling/schedule-input";
import { fakeDb, request, userId } from "../../groups/group-request";
import { apns, apnsByEnvironment, DAY, env, hostsOf, rules, scheduler, schedulerWithQuestion, start, token } from "./ring-support";

const pushToken = "cd".repeat(32);
const minute = 60_000;
const lead = 25 * minute;
const morning = start + 60 * minute;
const evening = start + 14 * 60 * minute;
const daily = rules({ morningMinutes: 540, eveningMinutes: 1320 });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function routes() {
  const state = scheduler(await env("REGISTRATION"));
  const bindings = { CALL_SCHEDULER: { idFromName: (id: string) => id, get: (id: string) => {
    expect(id).toBe(userId);
    return state.object;
  } } };
  const send = (method: "GET" | "PUT" | "DELETE", path: string, body?: object) => request(method, path, body, { bindings });
  return { ...state, send };
}

describe("通常の APNs と VoIP の登録", () => {
  it("それぞれの環境を保持し、一致した端末だけ解除する。サインアウトで両方消す", async () => {
    fakeDb();
    const { send, values, object, alarmAt } = await routes();
    const normal = "/v1/devices/push";
    const voip = "/v1/devices/voip";
    expect((await send("PUT", voip, { token })).status).toBe(204);
    expect((await send("PUT", normal, { token: pushToken, environment: "sandbox" })).status).toBe(204);
    expect(values.get("pushEnvironment")).toBe("sandbox");
    expect((await send("DELETE", normal, { token })).status).toBe(204);
    expect(values.get("pushToken")).toBe(pushToken);
    expect((await send("DELETE", normal, { token: pushToken.toUpperCase() })).status).toBe(204);
    expect(values.has("pushToken")).toBe(false);
    expect(values.has("pushRegisteredAt")).toBe(false);
    expect(await object.status()).toMatchObject({ device: true, deviceEnvironment: "production" });
    await send("PUT", normal, { token: pushToken });
    await send("DELETE", voip, { token });
    expect(values.get("pushToken")).toBe(pushToken);
    expect(values.get("pushEnvironment")).toBe("production");
    expect((await object.status()).device).toBe(false);
    await send("PUT", voip, { token });
    await object.setRules(daily);
    expect((await send("DELETE", "/v1/calls/schedule")).status).toBe(204);
    expect(values.size).toBe(0);
    expect(alarmAt()).toBeNull();
  });

  it("不正な環境や端末は登録しない", async () => {
    fakeDb();
    const { send, values } = await routes();
    for (const body of [{ token: "ab" }, { token, environment: "development" }]) {
      expect((await send("PUT", "/v1/devices/push", body)).status).toBe(400);
    }
    expect(values.size).toBe(0);
  });
});

describe("PUT /v1/calls/schedule の同期情報", () => {
  const observedAt = new Date(start).toISOString();
  const place = { label: "home", observedAt };
  const wakeMinutesByWeekday = [480, 420, 420, 435, 450, 465, 495];
  const body = { ...daily, wakeMinutesByWeekday, place, aiConsent: true };
  const path = "/v1/calls/schedule";
  const profile = { onboarded_at: observedAt, ring_for_calls: true, morning_call_auto: false, evening_call_auto: false, evening_call_minutes: 1320,
    wake_minutes: 450, ai_consent_version: "ai-v2", ai_consent_at: observedAt };

  it("端末が曜日の目安を送れないときも、本人のおまかせ設定と起床時刻で次の朝を返す", async () => {
    fakeDb(new Map([["fm_profiles", [{ ...profile, morning_call_auto: true }]], ["fm_tasks", []]]));
    const { send, object } = await routes();
    await object.setQuestion(Date.now() + 2 * DAY, Date.now());
    expect((await send("PUT", path, { ...daily, morningCallAuto: false, wakeMinutes: 600 })).status).toBe(200);
    const status = await send("GET", "/v1/calls/ring-status");
    const { morning } = z.object({ morning: z.iso.datetime() }).parse(await status.json());
    expect(new Date(morning).toLocaleTimeString("en-GB", { timeZone: "Asia/Tokyo" })).toBe("07:50:00");
  });

  it("同意と起床の目安と場所の区分を保存する。旧形式で置き直すと追加情報は残らない", async () => {
    fakeDb(new Map([["fm_profiles", [profile]], ["fm_tasks", []]]));
    const { send, values, object } = await routes();
    const response = await send("PUT", path, body);
    expect(response.status).toBe(200);
    expect(values.get("rules")).toMatchObject({ wakeMinutesByWeekday, place: { label: "home", observedAt: start }, aiConsent: true });
    expect(await response.json()).toEqual({ calls: await object.scheduled() });
    const previous = await object.scheduled();
    expect((await send("PUT", path, daily)).status).toBe(200);
    expect(values.get("rules")).toEqual({ ...callRulesInput.parse(daily), avoidCalls: [], morningCallAuto: false, eveningCallAuto: false, wakeMinutes: 450 });
    expect(await object.scheduled()).toEqual(previous);
  });

  it("夜の曜日差を次の着信に反映し、端末の古い時刻や申告より本人の指定・停止を優先する", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    const current = { ...profile, evening_call_auto: true, evening_call_minutes: 1320 as number | null };
    fakeDb(new Map([["fm_profiles", [current]], ["fm_tasks", []]]));
    const { object, send } = await routes();
    await object.setQuestion(start + 2 * DAY, start);
    const sync = async () => {
      expect((await send("PUT", path, { ...daily, eveningCallAuto: !current.evening_call_auto, eveningShifts: { 3: 90 } })).status).toBe(200);
      const response = await send("GET", "/v1/calls/ring-status");
      return z.object({ evening: z.iso.datetime().nullable() }).parse(await response.json()).evening;
    };
    expect(await sync()).toBe(new Date(evening).toISOString());
    await object.applyMissed({ kind: "missed", callKind: "evening", at: start, weekday: 3,
      reason: "commuting", preferredMinutes: 1290, adjustsTime: true });
    expect(await sync()).toBe(new Date(evening - 30 * minute).toISOString());
    current.evening_call_auto = false;
    current.evening_call_minutes = 1365;
    expect(await sync()).toBe(new Date(evening + 45 * minute).toISOString());
    current.evening_call_minutes = null;
    expect(await sync()).toBeNull();
  });

  it.each([true, false, undefined])("旧版の同意では場所を保存しない（端末の申告 %s）", async (aiConsent) => {
    fakeDb(new Map([["fm_profiles", [{ ...profile, ai_consent_version: "ai-v1" }]], ["fm_tasks", []]]));
    const { send, values } = await routes();
    expect((await send("PUT", path, { ...body, aiConsent })).status).toBe(200);
    expect(values.get("rules")).not.toHaveProperty("place");
    expect(values.get("rules")).not.toHaveProperty("aiConsent", true);
  });

  it("同意の取り消しで、古い場所も同じ本文に残った場所も保存しない", async () => {
    fakeDb(new Map([["fm_profiles", [profile]], ["fm_tasks", []]]));
    const { send, values } = await routes();
    expect((await send("PUT", path, body)).status).toBe(200);
    expect(values.get("rules")).toHaveProperty("place.label", "home");
    expect((await send("PUT", path, { ...body, aiConsent: false })).status).toBe(200);
    expect(values.get("rules")).toMatchObject({ wakeMinutesByWeekday, aiConsent: false });
    expect(values.get("rules")).not.toHaveProperty("place");
  });

  it("取り消しより前の同意で始めた同期が遅れても許可は戻らず、再同意後の同期でだけ戻る", async () => {
    const current = { ...profile };
    fakeDb(new Map([["fm_profiles", [current]], ["fm_tasks", []]]));
    const { object, values, send } = await routes();
    await object.revokeAIConsent(start + minute);
    expect((await send("PUT", path, body)).status).toBe(200);
    expect(values.get("rules")).toMatchObject({ aiConsent: false });
    expect(values.get("rules")).not.toHaveProperty("place");
    current.ai_consent_at = new Date(start + 2 * minute).toISOString();
    expect((await send("PUT", path, body)).status).toBe(200);
    expect(values.get("rules")).toMatchObject({ aiConsent: true, place: { label: "home" } });
  });

  it.each([
    { wakeMinutesByWeekday: [420] },
    ...[-15, 1440, 412, 420.5].map((value) => ({ wakeMinutesByWeekday: [...wakeMinutesByWeekday.slice(1), value] })),
    { place: { ...place, label: "other" } }, { place: { ...place, latitude: 0 } },
    { place: { ...place, observedAt: "invalid" } }, { aiConsent: "true" },
  ])("形式が違えば保存せず 400 を返す (%#)", async (change) => {
    const db = fakeDb();
    const { send, values } = await routes();
    expect((await send("PUT", path, { ...body, ...change })).status).toBe(400);
    expect(values.size).toBe(0);
    expect(db).not.toHaveBeenCalled();
  });
});

describe("着信前の同期", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
  });

  async function setup(register = true) {
    const state = await schedulerWithQuestion(await env("SYNC"));
    await state.object.setDevice(token, "production");
    await state.object.setRules(daily);
    if (register) await state.object.setDevice(pushToken, "production", "push");
    return state;
  }

  it("朝夜それぞれの25分前に合図を送り、規則が戻っても同じ日の分は送り直さない", async () => {
    const sent = apns(200);
    const { object, alarmAt } = await setup();
    expect(await object.scheduled()).toEqual([
      { kind: "morning", at: new Date(morning).toISOString() }, { kind: "evening", at: new Date(evening).toISOString() },
    ]);
    for (const [at, kind] of [[morning, "morning"], [evening, "evening"]] as const) {
      expect(alarmAt()).toBe(at - lead);
      vi.setSystemTime(at - lead);
      await object.alarm();
      const [url, init] = sent.mock.calls.at(-1) ?? ["", {}];
      const headers = new Headers(init.headers);
      expect(url).toBe(`https://api.push.apple.com:443/3/device/${pushToken}`);
      expect(headers.get("apns-push-type")).toBe("background");
      expect(headers.get("apns-priority")).toBe("5");
      expect(headers.get("apns-topic")).toBe("com.felsmata.app");
      expect(headers.get("apns-expiration")).toBe("0");
      expect(JSON.parse(init.body as string)).toEqual({ aps: { "content-available": 1 } });
      await object.setRules(daily);
      await object.alarm();
      expect(alarmAt()).toBe(at);
      expect((await object.status()).next?.kind).toBe(kind);
      vi.setSystemTime(at);
      await object.alarm();
      expect((await object.status()).last).toMatchObject({ kind, outcome: "sent" });
      await object.answered(kind);
    }
    expect(sent).toHaveBeenCalledTimes(4);
    expect((await object.status()).rings).toHaveLength(2);
    expect(alarmAt()).toBe(morning + DAY - lead);
  });

  it.each([["電話で鳴らすが切", false, true], ["聞くことがまだ無い", true, false]])(
    "%sでも、朝の25分前に無音の合図だけを送る", async (_, ringForCalls, asks) => {
      const sent = apns(200);
      const { object, alarmAt } = await setup();
      await object.setRules({ ...daily, ringForCalls });
      if (!asks) await object.setQuestion(0, start);
      expect(await object.scheduled()).toEqual([]);
      expect(alarmAt()).toBe(morning - lead);
      vi.setSystemTime(morning - lead);
      await object.alarm();
      expect(sent.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"))).toEqual(["background"]);
      vi.setSystemTime(morning);
      await object.alarm();
      expect(sent).toHaveBeenCalledTimes(1);
      expect((await object.status()).last).toBeNull();
    });

  it("予定で移動した朝の25分前に送る。送信中の時刻変更と試しの着信を残す", async () => {
    const { object, alarmAt } = await setup();
    const busy = [{ start: new Date(morning).toISOString(), end: new Date(morning + 20 * minute).toISOString() }];
    await object.setRules(rules({ morningMinutes: 540, busy }));
    const moved = morning + 30 * minute;
    expect(alarmAt()).toBe(moved - lead);
    vi.setSystemTime(moved - lead);
    const sent = apns(200).mockImplementationOnce(async () => {
      await object.setRules(rules({ morningMinutes: 630 }));
      await object.ringTest(60);
      return new Response(null, { status: 200 });
    });
    await object.alarm();
    expect(alarmAt()).toBe(moved - lead + minute);
    vi.setSystemTime(moved - lead + minute);
    await object.alarm();
    expect(alarmAt()).toBe(morning + 90 * minute);
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it.each(["未登録", "410", "503", "通信失敗", "例外"])("%s でも再実行せず、時刻どおりに電話する", async (failure) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent = apns(200);
    const { object, values, alarmAt } = await setup(failure !== "未登録");
    if (failure === "例外") vi.spyOn(pushes, "deliverBackgroundPush").mockRejectedValueOnce(new Error("failed"));
    if (failure === "通信失敗") sent.mockRejectedValueOnce(new TypeError("offline"));
    if (failure === "410") sent.mockResolvedValueOnce(Response.json({ reason: "Unregistered" }, { status: 410 }));
    if (failure === "503") sent.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status: 503 }));
    if (failure !== "未登録") {
      vi.setSystemTime(morning - lead);
      await expect(object.alarm()).resolves.toBeUndefined();
      await object.setRules(daily);
    }
    expect(values.has("pushToken")).toBe(!["未登録", "410"].includes(failure));
    expect((await object.status()).last).toBeNull();
    expect(alarmAt()).toBe(morning);
    vi.setSystemTime(morning);
    await object.alarm();
    expect((await object.status()).last).toMatchObject({ kind: "morning", outcome: "sent" });
    expect(sent.mock.calls.at(-1)?.[0]).toContain(token);
    if (failure === "410") expect(log.mock.calls).toEqual([["APNs", "background_push", 410, { reason: "Unregistered" }]]);
  });

  it("400 BadDeviceToken のときだけ環境を切り替え、通常の APNs だけを更新する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent = apnsByEnvironment({ production: [400, "BadDeviceToken"], sandbox: [200] });
    const { object, values } = await setup();
    vi.setSystemTime(morning - lead);
    await object.alarm();
    expect(hostsOf(sent)).toEqual(["api.push.apple.com", "api.sandbox.push.apple.com"]);
    expect(values.get("pushEnvironment")).toBe("sandbox");
    expect(values.get("voipEnvironment")).toBe("production");
  });

  it("sandbox からの 410 は production に再送せず通常の登録だけを消す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent = apnsByEnvironment({ production: [200], sandbox: [410, "Unregistered"] });
    const { object, values, alarmAt } = await setup(false);
    await object.setDevice(pushToken, "sandbox", "push");
    vi.setSystemTime(morning - lead);
    await object.alarm();
    expect(hostsOf(sent)).toEqual(["api.sandbox.push.apple.com"]);
    expect(values.has("pushToken")).toBe(false);
    expect(values.get("voipToken")).toBe(token);
    expect(alarmAt()).toBe(morning);
  });

  it("送信中の再登録は410で消さず、不明な理由に含まれる値をログに出さない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { object, values } = await setup();
    vi.setSystemTime(morning - lead);
    const sent = apns(200).mockImplementationOnce(async () => {
      await object.setDevice(pushToken, "sandbox", "push");
      return Response.json({ reason: pushToken }, { status: 410 });
    });
    await object.alarm();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(values.get("pushEnvironment")).toBe("sandbox");
    expect(log.mock.calls).toEqual([["APNs", "background_push", 410]]);
  });

  it("送信中にサインアウトしたら、その後に予定や登録を復元しない", async () => {
    const { object, values, alarmAt } = await setup();
    vi.setSystemTime(morning - lead);
    apns(200).mockImplementationOnce(async () => {
      await object.clear();
      return new Response(null, { status: 200 });
    });
    await object.alarm();
    expect(values.size).toBe(0);
    expect(alarmAt()).toBeNull();
  });

  it("同期と合意後の着信が同時でも、同期の例外で同じ電話を二度鳴らさない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent = apns(200);
    const { object, alarmAt } = await setup();
    await object.setAgreed([morning - lead - 15 * minute]);
    expect(alarmAt()).toBe(morning - lead);
    vi.spyOn(pushes, "deliverBackgroundPush").mockRejectedValueOnce(new Error("failed"));
    vi.setSystemTime(morning - lead);
    await expect(object.alarm()).resolves.toBeUndefined();
    await object.alarm();
    expect(log.mock.calls).toEqual([["APNs", "background_push", 0]]);
    expect(sent).toHaveBeenCalledTimes(1);
    expect((await object.status()).last?.kind).toBe("nudge");
    expect(alarmAt()).toBe(morning);
  });

  it("別の着信を送る間に25分前を過ぎても、予約済みの同期は一度送る", async () => {
    const { object, alarmAt } = await setup();
    const syncAt = morning - lead;
    vi.setSystemTime(syncAt - 6000);
    await object.ringTest(5);
    expect(alarmAt()).toBe(syncAt - 1000);
    vi.setSystemTime(syncAt - 1000);
    const sent = apns(200).mockImplementationOnce(() => {
      vi.setSystemTime(syncAt + 1000);
      return Promise.resolve(new Response(null, { status: 200 }));
    });
    await object.alarm();
    expect(alarmAt()).toBe(syncAt + 2000);
    vi.setSystemTime(syncAt + 2000);
    await object.alarm();
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls.at(-1)?.[0]).toContain(pushToken);
    expect(alarmAt()).toBe(morning);
  });

  it("深夜0時をまたいで夜の時刻を変更しても、同じ夜の同期は一度だけ", async () => {
    const sent = apns(200);
    const { object, alarmAt } = await setup();
    const midnight = start + 16 * 60 * minute;
    await object.setRules(rules({ morningMinutes: null, eveningMinutes: 1455, bedtimeMinutes: 1560 }));
    expect(alarmAt()).toBe(midnight - 10 * minute);
    vi.setSystemTime(midnight - 10 * minute);
    await object.alarm();
    vi.setSystemTime(midnight + minute);
    await object.setRules(rules({ morningMinutes: null, eveningMinutes: 1500, bedtimeMinutes: 1560 }));
    expect(alarmAt()).toBe(midnight + 60 * minute);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("同期が届く前に電話の時刻になれば着信だけ送る", async () => {
    const sent = apns(200);
    const { object, alarmAt } = await setup();
    expect(alarmAt()).toBe(morning - lead);
    vi.setSystemTime(morning);
    await object.alarm();
    expect(sent).toHaveBeenCalledTimes(1);
    expect((await object.status()).last).toMatchObject({ kind: "morning", outcome: "sent" });
  });
});
