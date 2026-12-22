import { afterEach, expect, it, vi } from "vitest";
import { fakeDb, request, userId } from "./group-request";
import { apns, env, rules, schedulerWithQuestion, start, token } from "./ring-support";

const minute = 60_000;
const at = (minutes: number) => new Date(start + minutes * minute).toISOString();
const automatic = rules({ eveningMinutes: 1320, checkinAfter: [at(90)] });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("新規と旧版は既定で切。朝夜の時刻・おまかせは新旧どちらからでも独立して保存できる", async () => {
  const row = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450,
    morning_call_minutes: 480, morning_call_auto: true, evening_call_minutes: 1320, evening_call_auto: false,
    metric_sources: {}, onboarded_at: null,
  };
  fakeDb().mockImplementation((url, init) => {
    if (!url.pathname.endsWith("/fm_profiles")) return Response.json([]);
    if (init.method === "PATCH" && typeof init.body === "string") Object.assign(row, JSON.parse(init.body));
    return Response.json([row]);
  });
  const { object } = await schedulerWithQuestion(await env("PERMISSION"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const send = async (method: string, path: string, body?: object) => {
    const response = await request(method, path, body, { bindings });
    expect(response.status).toBe(200);
    return response.json();
  };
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
