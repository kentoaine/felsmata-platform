import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { confirmMissed, missedRule, settleAnswer, slotFor, type MissedRule, type RingHistory } from "../../../src/calls/scheduling/ring-history";
import { apns, DAY, env, rules, schedulerWithQuestion, start, token } from "./ring-support";

const minute = 60_000;
const first = start + minute;
const missed = { kind: "morning", weekday: 3, at: first } as const;
const feedback: MissedRule = {
  kind: "missed", callKind: missed.kind, weekday: missed.weekday, at: first, reason: "sleeping", preferredMinutes: null,
};
const auto = { ...rules({ wakeMinutesByWeekday: [450, 420, 480, 420, 420, 450, 450] }), morningCallAuto: true, wakeMinutes: 420 };
const blank = (): RingHistory => ({ slots: {}, morningShifts: {} });
const night = { ...auto, eveningCallAuto: true, eveningMinutes: 1320 };
const nightRule: MissedRule = { ...feedback, callKind: "evening", preferredMinutes: 1290, adjustsTime: true };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["sleeping", null, 30], ["commuting", null, 0], ["busy", null, 0], ["unnoticed", null, 0], ["other", null, 0],
  ["commuting", 545, 45], ["sleeping", 510, 15], ["other", 360, -30], ["busy", 720, 180],
] as const)("理由 %s・希望 %s で火曜の差は %i 分。再送でも一度だけ", (reason, preferredMinutes, expected) => {
  const state = blank();
  const rule = { ...feedback, reason, preferredMinutes };
  confirmMissed(state, rule, auto);
  confirmMissed(state, rule, auto);
  expect(state.morningShifts[3] ?? 0).toBe(expected);
  expect(state.morningShifts[4]).toBeUndefined();
  expect(slotFor(state, "morning", 3).feedback).toEqual({ reason, at: first });
  expect(slotFor(state, "evening", 3).feedback).toBeUndefined();
});

it("寝ていたときも180分まで。時刻の希望は累積せず置き換え、夜と移動中の記録では動かさない", () => {
  const state = blank();
  for (let week = 0; week < 8; week++) confirmMissed(state, { ...feedback, at: first + week * 7 * DAY }, auto);
  expect(state.morningShifts[3]).toBe(180);
  const at = first + 56 * DAY;
  confirmMissed(state, { ...feedback, at, preferredMinutes: 485 }, auto);
  expect(state.morningShifts[3]).toBe(-15);
  confirmMissed(state, { ...feedback, at: at + DAY, reason: "commuting" }, auto);
  confirmMissed(state, { ...feedback, callKind: "evening", preferredMinutes: 1300 }, auto);
  expect(state.morningShifts[3]).toBe(-15);
});

it.each([
  [1320, 1130, -120], [1320, 1297, -30], [1320, 1327, 0], [1320, 1328, 15],
  [1320, 90, 120], [1380, 0, 60], [1500, 30, -30], [1500, 1430, -75],
])("夜の基準 %i・希望 %i なら火曜の差だけ %i 分。既存の朝と再送に影響しない", (eveningMinutes, preferredMinutes, expected) => {
  const state = blank();
  confirmMissed(state, feedback, auto);
  const rule = { ...nightRule, preferredMinutes };
  confirmMissed(state, rule, { ...night, eveningMinutes });
  confirmMissed(state, rule, { ...night, eveningMinutes: 1200 });
  expect(state.eveningShifts).toEqual({ 3: expected });
  expect(state.morningShifts).toEqual({ 3: 30 });
});

it.each(["sleeping", "commuting", "busy", "unnoticed", "other"] as const)("夜の %s は希望なしなら理由だけを更新する", reason => {
  const state = blank();
  confirmMissed(state, nightRule, night);
  const at = first + 7 * DAY;
  confirmMissed(state, { ...nightRule, at, preferredMinutes: 1350 }, night);
  confirmMissed(state, { ...feedback, callKind: "evening", reason, at: at + 7 * DAY }, night);
  confirmMissed(state, nightRule, night);
  expect(state.eveningShifts).toEqual({ 3: 30 });
  expect(slotFor(state, "evening", 3).feedback).toEqual({ at: at + 7 * DAY, reason });
});

it("旧版の夜の記録だけの項目や、停止中で基準のない夜は差を作らない", () => {
  const state = blank();
  const old = missedRule.parse({ ...feedback, callKind: "evening", preferredMinutes: 1290 });
  expect(old.preferredMinutes).toBeNull();
  confirmMissed(state, old, night);
  confirmMissed(state, { ...nightRule, at: first + DAY }, { ...night, eveningMinutes: null });
  expect(state.eveningShifts).toBeUndefined();
  expect(slotFor(state, "evening", 3).feedback).toEqual({ at: first + DAY, reason: "sleeping" });
});

it("実績は種類・曜日ごとに直近8回。実績だけでは動かさず、質問は直近1件に限る", () => {
  const state = blank();
  for (let week = 0; week < 10; week++) {
    const at = first + week * 7 * DAY;
    state.pending = { ...missed, at, until: at + 10 * minute };
    if (week % 3 === 0) settleAnswer(state, at + 11 * minute);
    else settleAnswer(state, at + minute, "morning");
  }
  expect(slotFor(state, "morning", 3).answers).toEqual([true, false, true, true, false, true, true, false]);
  expect(slotFor(state, "evening", 3).answers).toEqual([]);
  expect(slotFor(state, "morning", 2).answers).toEqual([]);
  expect(state.morningShifts).toEqual({});
  expect(state.missed?.at).toBe(first + 63 * DAY);
});

async function dial() {
  const fetchMock = apns(200);
  const { object, values } = await schedulerWithQuestion(await env("RESPONSE"));
  await object.setDevice(token, "production");
  await object.setRules(rules());
  vi.setSystemTime(first);
  await object.alarm();
  return { object, values, fetchMock };
}

it.each([0, 10])("最初または鳴らし直しに応答（%i分後）すれば質問を残さない", async (elapsed) => {
  const { object, values, fetchMock } = await dial();
  vi.setSystemTime(first + elapsed * minute);
  if (elapsed) await object.alarm();
  vi.setSystemTime(Date.now() + 5000);
  expect(await object.answered("morning")).toBeUndefined();
  vi.setSystemTime(first + 20 * minute);
  await object.alarm();
  expect(await object.answered("manual")).toBeUndefined();
  expect(values.get("history")).toMatchObject({ slots: { "morning:3": { answers: [true] } } });
  expect(fetchMock).toHaveBeenCalledTimes(elapsed ? 2 : 1);
});

it("鳴らし直しの着信期限後に残し、nudge では使わず次の通話だけに渡す", async () => {
  const { object, values } = await dial();
  vi.setSystemTime(first + 10 * minute);
  await object.alarm();
  expect(await object.answered("manual")).toBeUndefined();
  vi.setSystemTime(first + 11 * minute);
  await object.alarm();
  expect(await object.answered("nudge")).toBeUndefined();
  expect(values.get("history")).toMatchObject({ missed, slots: { "morning:3": { answers: [false] } } });
  expect(await object.answered("checkin")).toEqual(missed);
  expect(await object.answered("manual")).toBeUndefined();
});

it("最初の着信から24時間を過ぎたら渡さない", async () => {
  const { object } = await dial();
  vi.setSystemTime(first + DAY + 1);
  expect(await object.answered("manual")).toBeUndefined();
});

it("鳴らし直しのアラームが遅れても応答は一度だけ数え、元の電話を未応答にしない", async () => {
  const { object, values, fetchMock } = await dial();
  vi.setSystemTime(first + 12 * minute);
  await object.alarm();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 5000);
  expect(await object.answered("morning")).toBeUndefined();
  expect(values.get("history")).toMatchObject({ slots: { "morning:3": { answers: [true] } } });
});

it("未応答を次の通話に渡した後は期限を過ぎた鳴らし直しを送らない", async () => {
  const { object, fetchMock } = await dial();
  vi.setSystemTime(first + 12 * minute);
  expect(await object.answered("manual")).toEqual(missed);
  await object.alarm();
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("開始失敗で質問を戻すときも新しい未応答を上書きせず、サインアウト後は戻さない", async () => {
  const { object } = await dial();
  vi.setSystemTime(first + 12 * minute);
  expect(await object.answered("manual")).toEqual(missed);
  const newer = { ...missed, kind: "evening" as const, at: first + minute };
  await object.restoreUnasked(newer);
  await object.restoreUnasked(missed);
  expect(await object.answered("manual")).toEqual(newer);
  await object.clear();
  await object.restoreUnasked(newer);
  expect(await object.answered("manual")).toBeUndefined();
});

it("確認した曜日の差は予定の同期をまたいで残り、指定と停止が優先される", async () => {
  const { object } = await schedulerWithQuestion(await env("CONFIRMED"));
  await object.setRules(auto);
  const morning = async () => (await object.status()).morning;
  expect(await morning()).toBe(new Date(start + 20 * minute).toISOString());
  await object.applyMissed(feedback);
  await object.setRules(auto);
  expect(await morning()).toBe(new Date(start + 50 * minute).toISOString());
  await object.setRules({ ...auto, morningCallAuto: false });
  expect(await morning()).toBe(new Date(first).toISOString());
  await object.setRules({ ...auto, morningMinutes: null });
  expect(await morning()).toBeNull();
});

it("夜の承認の再送では、後から同期した指定や停止を古い設定で上書きしない", async () => {
  const { object } = await schedulerWithQuestion(await env("EVENING"));
  await object.setRules(night);
  await object.applyMissed(nightRule, night);
  expect((await object.status()).evening).toBe(new Date(start + 810 * minute).toISOString());
  await object.setRules({ ...night, eveningCallAuto: false, eveningMinutes: 1350 });
  await object.applyMissed(nightRule, night);
  expect((await object.status()).evening).toBe(new Date(start + 870 * minute).toISOString());
  await object.setRules({ ...night, eveningMinutes: null });
  await object.applyMissed(nightRule, night);
  expect((await object.status()).evening).toBeNull();
});
