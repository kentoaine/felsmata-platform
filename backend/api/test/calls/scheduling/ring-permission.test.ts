import { afterEach, expect, it, vi } from "vitest";
import { AI_CONSENT_VERSION } from "../../../src/ai/ai-consent";
import { fakeDb, request, userId } from "../../groups/group-request";
import { apns, env, rules, schedulerWithQuestion, start, token } from "./ring-support";

const minute = 60_000;
const at = (minutes: number) => new Date(start + minutes * minute).toISOString();
const automatic = rules({ eveningMinutes: 1320, checkinAfter: [at(90)] });
const schedule = { ...automatic, checkinAfter: [at(90)] };
const consent = { aiConsent: { enabled: true, version: AI_CONSENT_VERSION } };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function profileRoutes(settings: { onboarded_at: string | null; ring_for_calls?: boolean }) {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const row = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450,
    morning_call_minutes: 480, morning_call_auto: true, evening_call_minutes: 1320, evening_call_auto: false,
    metric_sources: {}, ...settings,
  };
  const db = fakeDb().mockImplementation((url, init) => {
    if (!url.pathname.endsWith("/fm_profiles")) return Response.json([]);
    if (init.method === "PATCH" && typeof init.body === "string") {
      if (url.searchParams.get("onboarded_at") === "is.null" && row.onboarded_at !== null) return Response.json([]);
      Object.assign(row, JSON.parse(init.body));
    }
    return Response.json([row]);
  });
  const { object } = await schedulerWithQuestion(await env("PERMISSION"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const send = async (method: string, path: string, body?: object) => {
    const response = await request(method, path, body, { bindings });
    expect(response.status).toBe(200);
    return response.json();
  };
  return { send, object, row, db };
}

it("許可がなければ切。朝夜の時刻・おまかせは新旧どちらからでも独立して保存できる", async () => {
  const { send, row } = await profileRoutes({ onboarded_at: at(-1) });
  expect(await send("GET", "/v1/me")).toEqual({ profile: { ...row, ring_for_calls: false }, categories: [] });
  expect(await send("PUT", "/v1/me", { ringForCalls: true })).toMatchObject({
    profile: { ring_for_calls: true, morning_call_minutes: 480, morning_call_auto: true, evening_call_auto: false },
  });
  expect(await send("GET", "/v1/me")).toMatchObject({ profile: { ring_for_calls: true } });
  expect(await send("PUT", "/v1/me", { morningCallAuto: false, eveningCallMinutes: 1380 }))
    .toMatchObject({ profile: { ring_for_calls: true, morning_call_auto: false, morning_call_minutes: 480, evening_call_minutes: 1380 } });
  expect(await send("PUT", "/v1/me", { ringForCalls: false })).toMatchObject({
    profile: { ring_for_calls: false, morning_call_auto: false, evening_call_minutes: 1380, evening_call_auto: false },
  });
  expect(await send("GET", "/v1/me")).toMatchObject({ profile: { ring_for_calls: false, evening_call_minutes: 1380 } });
  expect(await send("PUT", "/v1/calls/schedule", { ...automatic, checkinAfter: [], ringForCalls: true }))
    .toEqual({ calls: [] });
});

it.each([true, false])("初回設定中は AI 同意と同期だけで着信しない（保存値 %s）", async ring_for_calls => {
  const { send, object } = await profileRoutes({ onboarded_at: null, ring_for_calls });
  const test = await object.ringTest(30);
  expect(await send("PUT", "/v1/calls/schedule", schedule)).toEqual({ calls: [{ at: test, kind: "test" }] });
  expect(await send("PUT", "/v1/me", consent)).toMatchObject({
    profile: { onboarded_at: null, ai_consent_version: AI_CONSENT_VERSION, ring_for_calls: false },
  });
  expect(await send("GET", "/v1/me")).toMatchObject({ profile: { ring_for_calls: false } });
  expect(await object.scheduled()).toEqual([{ at: test, kind: "test" }]);
});

it.each([true, false])("初回設定中は未完了があり、端末が完了を申告しても自動送信はない（保存値 %s）", async ring_for_calls => {
  const { send, object } = await profileRoutes({ onboarded_at: null, ring_for_calls });
  await object.setDevice(token, "production");
  await object.setDevice(token, "production", "push");
  await object.setTaskContact(true, start);
  expect(await send("PUT", "/v1/calls/schedule", { ...schedule, onboarded: true, ringForCalls: true })).toEqual({ calls: [] });
  await object.setTaskContact(true, start + 1);
  expect(await object.scheduled()).toEqual([]);
  const pushes = apns(200);
  for (const offset of [1, 815, 840]) {
    vi.setSystemTime(start + offset * minute);
    await object.alarm();
  }
  expect(pushes).not.toHaveBeenCalled();
});

it("初回設定中に追加した未完了は、電話を切のまま設定を終えてから朝夜を通知する", async () => {
  const { send, object } = await profileRoutes({ onboarded_at: null, ring_for_calls: false });
  await send("PUT", "/v1/calls/schedule", { ...schedule, wakeMinutesByWeekday: Array(7).fill(480) });
  await object.setTaskContact(true, start);
  expect(await object.scheduled()).toEqual([]);
  vi.setSystemTime(start + minute);
  await send("PUT", "/v1/me", { onboarded: true, ringForCalls: false });
  expect((await object.scheduled()).map(row => row.kind)).toEqual(["morning", "evening"]);
});

it.each(["GET", "PUT"])("旧既定で入のまま再開しても、%s /me で以前の自動予約だけを取り消す", async method => {
  const { object, send } = await profileRoutes({ onboarded_at: null, ring_for_calls: true });
  await object.setRules(automatic);
  const test = await object.ringTest(30);
  expect((await object.scheduled()).map(call => call.kind)).toContain("morning");
  await send(method, "/v1/me", method === "GET" ? undefined : consent);
  expect(await object.scheduled()).toEqual([{ at: test, kind: "test" }]);
});

it("許可の保存だけでは完了前に自動着信しない", async () => {
  const { send, object } = await profileRoutes({ onboarded_at: null, ring_for_calls: false });
  await object.setRules({ ...automatic, ringForCalls: false });
  expect(await send("PUT", "/v1/me", { ringForCalls: true })).toMatchObject({
    profile: { onboarded_at: null, ring_for_calls: false },
  });
  expect(await object.scheduled()).toEqual([]);
});

it("旧形式の着信許可があれば、合意した開始を予約する", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const { object } = await schedulerWithQuestion({ ...await env("OLD"), TIME_ZONE: "Asia/Tokyo" });
  await object.setRingForCalls(true, start);
  await object.setAgreed([start]);
  expect(await object.scheduled()).toEqual([{ at: at(15), kind: "nudge" }]);
  await object.setDevice(token, "production");
  apns(200);
  vi.setSystemTime(start + 15 * minute);
  await object.alarm();
  expect((await object.status()).last).toMatchObject({ kind: "nudge", outcome: "sent" });
});

it("旧形式の着信許可で最初の無音同期を送り、朝夜の予約と夜の同期を残す", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const { object, values, alarmAt, syncAt } = await schedulerWithQuestion(await env("MIGRATE"));
  await object.setDevice(token, "production", "push");
  await object.setRules(rules({ morningMinutes: 540, eveningMinutes: 1320 }));
  values.set("ringSetting", { enabled: true, updatedAt: start });
  const pushes = apns(200);
  expect(alarmAt()).toBe(start + 35 * minute);
  vi.setSystemTime(start + 35 * minute);
  await object.alarm();
  expect(await object.scheduled()).toEqual([{ kind: "morning", at: at(60) }, { kind: "evening", at: at(840) }]);
  expect(pushes.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"))).toEqual(["background"]);
  expect(alarmAt()).toBe(start + 60 * minute);
  expect(syncAt()).toBe(start + 815 * minute);
});

it.each([true, false])("旧形式の入が新しい日時でもプロフィールの初回設定済み %s を取り込み、以後は古い更新を拒む", async onboarded => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const { object, values } = await schedulerWithQuestion(await env("MIGRATEPROFILE"));
  values.set("ringSetting", { enabled: true, updatedAt: start });
  await object.setRules({ ...automatic, onboarded, ringForCalls: false, ringUpdatedAt: start - minute });
  await object.setTaskContact(true, start);
  await object.setRingForCalls(true, start - 2 * minute, true);
  expect((await object.scheduled()).map(call => call.kind)).toEqual(onboarded ? ["morning", "evening"] : []);
});

it("初回設定中にも残る旧形式の切は、設定済みを確認してから通知を予約する", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const { object, values } = await schedulerWithQuestion(await env("MIGRATEOFF"));
  await object.setRules(automatic);
  values.set("ringSetting", { enabled: false, updatedAt: start });
  await object.setTaskContact(true, start);
  expect(await object.scheduled()).toEqual([]);
  await object.setRules({ ...automatic, ringForCalls: false, ringUpdatedAt: start - minute });
  expect((await object.scheduled()).map(call => call.kind)).toEqual(["morning", "evening"]);
});

it.each([true, false])("完了だけを送ると、再同期後も自動着信しない（保存値 %s）", async ring_for_calls => {
  const { send, object, row } = await profileRoutes({ onboarded_at: null, ring_for_calls });
  await object.setRules(automatic);
  expect(await send("PUT", "/v1/me", { onboarded: true })).toMatchObject({
    profile: { onboarded_at: at(0), ring_for_calls: false },
  });
  expect(row.ring_for_calls).toBe(false);
  expect(await object.scheduled()).toEqual([]);
  expect(await send("PUT", "/v1/calls/schedule", schedule)).toEqual({ calls: [] });
});

it("詳細設定で明示して完了すると、用件があれば自動着信を予約する", async () => {
  const { send, object } = await profileRoutes({ onboarded_at: null, ring_for_calls: false });
  await send("PUT", "/v1/calls/schedule", schedule);
  vi.setSystemTime(start + minute);
  expect(await send("PUT", "/v1/me", { onboarded: true, ringForCalls: true })).toMatchObject({
    profile: { onboarded_at: at(1), ring_for_calls: true },
  });
  expect((await object.scheduled()).map(call => call.kind)).toContain("checkin");
});

it.each([true, false])("完了済みなら同意と完了の再送で本人の着信設定 %s を変えない", async ring_for_calls => {
  const previous = { onboarded_at: at(-1), ring_for_calls };
  const { send, object } = await profileRoutes(previous);
  await send("PUT", "/v1/calls/schedule", schedule);
  await send("PUT", "/v1/me", consent);
  expect(await send("PUT", "/v1/me", { onboarded: true })).toMatchObject({ profile: previous });
  expect((await object.scheduled()).some(call => call.kind === "checkin")).toBe(ring_for_calls);
});

it("完了を保存する直前に別の端末で選んだ入を、遅れた完了だけの送信で上書きしない", async () => {
  const { send, object, row, db } = await profileRoutes({ onboarded_at: null, ring_for_calls: false });
  await object.setRules(automatic);
  db.mockImplementationOnce(() => {
    const before = Response.json([row]);
    Object.assign(row, { onboarded_at: at(0), ring_for_calls: true });
    vi.setSystemTime(start + minute);
    return before;
  });
  expect(await send("PUT", "/v1/me", { onboarded: true })).toMatchObject({
    profile: { onboarded_at: at(0), ring_for_calls: true },
  });
  expect((await object.scheduled()).map(call => call.kind)).toContain("checkin");
});

it("プロフィールが無いときに端末から許可を送っても自動着信を予約しない", async () => {
  const { send, object } = await profileRoutes({ onboarded_at: null });
  await object.setRules({ ...automatic, ringUpdatedAt: start - minute });
  fakeDb();
  expect(await send("PUT", "/v1/calls/schedule", schedule)).toEqual({ calls: [] });
});

it("更新日時のない古い入の同期で直近の切を取り消さない", async () => {
  const { send, object } = await profileRoutes({ onboarded_at: at(-2), ring_for_calls: true });
  await object.setRingForCalls(false, start - minute);
  expect(await send("PUT", "/v1/calls/schedule", schedule)).toEqual({ calls: [] });
});

it.each([null, "true", 1])("着信の許可は真偽値だけを受け付ける（%s）", async ringForCalls => {
  const db = fakeDb();
  const response = await request("PUT", "/v1/me", { ringForCalls });
  expect(response.status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it.each(["morning", "evening", "checkin", "nudge", "retry", "reconsider"] as const)(
  "設定がない旧予約と切にした後の %s は送らず、次も置かない", async kind => {
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const fetchMock = apns(200);
    const { object, values, alarmAt, syncAt } = await schedulerWithQuestion(await env("OFF"));
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    const call = { kind: kind === "retry" || kind === "reconsider" ? "morning" : kind, at: start + minute,
      date: "2026-12-08", retry: kind === "retry", reconsiderFrom: kind === "reconsider" ? start : undefined };
    for (const ringForCalls of [undefined, false]) {
      vi.setSystemTime(start);
      await object.setRules({ ...automatic, ringForCalls });
      await object.setAgreed([start]);
      expect(await object.scheduled()).toEqual([]);
      values.set("calls", [call]);
      vi.setSystemTime(start + minute);
      await object.alarm();
      expect((await object.status()).next).toBeNull();
      expect(alarmAt()).toBe(syncAt());
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

it("切にすると再試行を外し、遅れて着いた古い設定では戻さず、本人が頼んだ着信だけを残す", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const fetchMock = apns(200);
  const { object } = await schedulerWithQuestion(await env("RETRYOFF"));
  await object.setDevice(token, "production");
  await object.setRules({ ...automatic, ringForCalls: true, ringUpdatedAt: start });
  await object.setAgreed([start + 20 * minute]);
  expect((await object.scheduled()).map(c => c.kind)).toEqual(["morning", "nudge", "checkin", "evening"]);
  vi.setSystemTime(start + minute);
  await object.alarm();
  expect((await object.scheduled())[0]).toEqual({ kind: "morning", at: at(11) });
  const test = await object.ringTest(60);
  await object.setRingForCalls(false, Date.now());
  await object.setRules({ ...automatic, ringForCalls: true, ringUpdatedAt: start });
  expect(await object.scheduled()).toEqual([{ at: test, kind: "test" }]);
  vi.setSystemTime(Date.parse(test));
  await object.alarm();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((await object.status()).last).toMatchObject({ test: true, outcome: "sent" });
  expect(await object.scheduled()).toEqual([]);
});
