import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const date = "2026-12-08";
const first = { actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: start + 30 * minute, agreed: true };
const second = { actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: start + 120 * minute, agreed: true };
const settings = rules({ morningMinutes: null, ladder: { plan: { date, blocks: [first, second], outlooks: [] } } });
const nudge = (at: number) => ({ at: new Date(at + 15 * minute).toISOString(), kind: "nudge" });

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup() {
  const state = scheduler({ ...await env("DAYSTARTS"), TIME_ZONE: "Asia/Tokyo", MORNING_DRAFT_ENABLED: "false" });
  await state.object.setDevice(token, "production");
  await state.object.setDevice(token, "production", "push");
  await state.object.setRules(settings);
  await state.object.setAgreed([first.start, second.start]);
  return state;
}

it("仮案・保存結果不明の間は着手を促さず、承認後も取り下げたタスクを旧端末や再送が復活させない", async () => {
  const { object } = await setup();
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 0, "draft");
  expect(await object.scheduled()).toEqual([]);
  await object.dayStarts(date, 1, "draft", []);
  expect(await object.scheduled()).toEqual([]);
  await object.dayStarts(date, 2, "approve", [first, second]);
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 2, "withdraw");
  expect(await object.scheduled()).toEqual([]);
  await object.dayStarts(date, 3, "withdraw", [second]);
  await object.dayStarts(date, 2, "approve", [first, second]);
  await object.setRules(settings);
  await object.setAgreed([first.start, second.start]);
  expect(await object.scheduled()).toEqual([nudge(second.start)]);
  const sends = apns(200);
  vi.setSystemTime(first.start + 15 * minute);
  await object.alarm();
  expect(sends).not.toHaveBeenCalled();
  vi.setSystemTime(second.start + 15 * minute);
  await object.alarm();
  expect(sends).toHaveBeenCalledTimes(1);
});

it("取り下げ後に残った古い予約も送信時に除外し、翌日の予約には影響しない", async () => {
  const { object, values } = await setup();
  const queued = values.get("calls");
  await object.dayStarts(date, 3, "withdraw", []);
  values.set("calls", queued);
  const sends = apns(200);
  vi.setSystemTime(first.start + 15 * minute);
  await object.alarm();
  expect(sends).not.toHaveBeenCalled();
  vi.setSystemTime(start + DAY);
  const tomorrow = { ...first, start: first.start + DAY };
  await object.setRules(rules({ morningMinutes: null, ladder: { plan: {
    date: "2026-12-09", blocks: [tomorrow], outlooks: [],
  } } }));
  await object.setAgreed([tomorrow.start]);
  expect(await object.scheduled()).toEqual([nudge(tomorrow.start)]);
});

it("旧端末で時刻だけの予約に戻っても当日の取り下げを保ち、朝の連絡は残す", async () => {
  const { object } = await setup();
  await object.dayStarts(date, 3, "withdraw", []);
  await object.clear();
  await object.setRules(rules());
  await object.setQuestion(start + DAY, start);
  await object.setAgreed([first.start]);
  expect(await object.scheduled()).toEqual([{ at: new Date(start + minute).toISOString(), kind: "morning" }]);
});
