import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apns, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const at = (minutes: number) => new Date(start + minutes * minute).toISOString();
const quiet = { morningMinutes: null, eveningMinutes: null };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function phone(change: Parameters<typeof rules>[0] & { ringForCalls?: boolean } = {}, registered = true) {
  const state = scheduler(await env("ARRIVAL" + crypto.randomUUID()));
  if (registered) await state.object.setDevice(token, "production");
  const { ringForCalls = true, ...schedule } = change;
  await state.object.setRules({ ...rules({ ...quiet, ...schedule }), ringForCalls });
  return state;
}

it("計画の質問がなくても、着いて5分後に取りかかりの電話を1回鳴らす", async () => {
  const push = apns(200);
  const { object, alarmAt } = await phone();
  expect(await object.ringOnArrival()).toBe(at(5));
  expect(alarmAt()).toBe(start + 5 * minute);
  vi.setSystemTime(start + 5 * minute);
  await object.alarm();
  expect(push).toHaveBeenCalledTimes(1);
  expect((await object.status()).last).toMatchObject({ kind: "nudge", outcome: "sent" });
  expect(await object.scheduled()).toEqual([]);
});

it.each([
  ["設定が切", { ringForCalls: false }],
  ["すぐ予定が始まる", { busy: [{ start: at(15), end: at(60) }] }],
  ["電話を避ける時間", { avoidCalls: [{ start: at(0), end: at(60) }] }],
])("%sなら鳴らさず、通知に任せる", async (_, change) => {
  const { object } = await phone(change);
  expect(await object.ringOnArrival()).toBeNull();
  expect(await object.scheduled()).toEqual([]);
});

it("端末が電話を受けられなければ、通知に任せる", async () => {
  const { object } = await phone({}, false);
  expect(await object.ringOnArrival()).toBeNull();
});

it.each(["離れた", "集中を始めた", "本人から電話した"])("鳴る前に%sら取り消す", async event => {
  const push = apns(200);
  const { object } = await phone();
  await object.ringOnArrival();
  vi.setSystemTime(start + 2 * minute);
  if (event === "離れた") await object.cancelArrival();
  else if (event === "集中を始めた") await object.focusStarted(Date.now());
  else await object.answered("manual");
  vi.setSystemTime(start + 5 * minute);
  await object.alarm();
  expect(push).not.toHaveBeenCalled();
});

it("予約の後に設定を切るか、予定が入れば鳴らさない。予定の送り直しだけなら残す", async () => {
  const off = await phone();
  await off.object.ringOnArrival();
  await off.object.setRingForCalls(false, start + minute);
  expect(await off.object.scheduled()).toEqual([]);
  const changed = await phone();
  await changed.object.ringOnArrival();
  await changed.object.setRules(rules(quiet));
  expect(await changed.object.scheduled()).toHaveLength(1);
  await changed.object.setRules(rules({ ...quiet, busy: [{ start: at(5), end: at(60) }] }));
  expect(await changed.object.scheduled()).toEqual([]);
});

it("前の電話から90分は空け、合わせて1日3回までにする", async () => {
  apns(200);
  const { object } = await phone();
  const results: boolean[] = [];
  for (const offset of [0, 60, 95, 190, 285]) {
    vi.setSystemTime(start + offset * minute);
    const ring = await object.ringOnArrival();
    results.push(ring !== null);
    if (!ring) continue;
    vi.setSystemTime(Date.parse(ring));
    await object.alarm();
  }
  expect(results).toEqual([true, false, true, true, false]);
});

it("近くに合意した開始の電話があれば、着いたときの電話を重ねない", async () => {
  const { object } = await phone();
  await object.setAgreed([start + 20 * minute]);
  expect(await object.ringOnArrival()).toBeNull();
  expect(await object.scheduled()).toHaveLength(1);
});
