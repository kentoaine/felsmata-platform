import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const date = "2026-12-08";
const first = { actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: start + 30 * minute, agreed: true };
const second = { actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: start + 120 * minute, agreed: true };
const none = { all: false, tasks: [], actions: [] };
const all = { ...none, all: true };
const withdrawFirst = { ...none, tasks: [first.taskId] };
const settings = rules({ morningMinutes: null, ladder: { plan: { date, blocks: [first, second], outlooks: [] } } });
const nudge = (at: number) => ({ at: new Date(at + 15 * minute).toISOString(), kind: "nudge" });

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup() {
  const state = scheduler({ ...await env("DAYSTARTS"), TIME_ZONE: "Asia/Tokyo", MORNING_DRAFT_ENABLED: "false" });
  await state.object.setDevice(token, "production");
  await state.object.setDevice(token, "production", "push");
  await state.object.setRules(settings);
  await state.object.setAgreed([first.start, second.start], [first.taskId, second.taskId]);
  return state;
}

it("仮案と承認で個別の約束を止めず、取り下げたタスクは保存中・旧端末・再送でも止める", async () => {
  const { object } = await setup();
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 0, "draft", undefined, none);
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 1, "draft", [], none);
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 1, "approve", undefined, none);
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 2, "approve", [first, second], none);
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  await object.dayStarts(date, 2, "withdraw", undefined, withdrawFirst);
  expect(await object.scheduled()).toEqual([nudge(second.start)]);
  await object.dayStarts(date, 3, "withdraw", [second], withdrawFirst);
  await object.dayStarts(date, 2, "approve", [first, second], none);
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
  await object.dayStarts(date, 3, "withdraw", [], all);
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
  await object.dayStarts(date, 3, "withdraw", [], all);
  await object.clear();
  await object.setRules(rules());
  await object.setQuestion(start + DAY, start);
  await object.setAgreed([first.start]);
  expect(await object.scheduled()).toEqual([{ at: new Date(start + minute).toISOString(), kind: "morning" }]);
});

it("案を開いて閉じたままでも個別に約束した開始の電話は一度届く", async () => {
  const { object } = await setup();
  await object.dayStarts(date, 1, "draft", [], none);
  const sends = apns(200);
  vi.setSystemTime(first.start + 15 * minute);
  await object.alarm();
  await object.alarm();
  expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"))).toEqual(["voip"]);
});

it("承認後の新しい約束は鳴り、別のタスクが同じ時刻を指定しても合意を流用しない", async () => {
  const { object } = await setup();
  await object.dayStarts(date, 2, "approve", [first], none);
  const late = { taskId: crypto.randomUUID(), actionId: crypto.randomUUID(), start: start + 240 * minute, agreed: true };
  const wrong = { ...late, taskId: crypto.randomUUID(), actionId: crypto.randomUUID() };
  const tasks = [first, second, late];
  await object.setRules(rules({ morningMinutes: null, ladder: { plan: { date, blocks: [...tasks, wrong], outlooks: [] } } }));
  await object.setAgreed(tasks.map(b => b.start), tasks.map(b => b.taskId));
  expect(await object.scheduled()).toEqual(tasks.map(b => nudge(b.start)));
  await object.dayStarts(date, 3, "remove-step", [], { ...none, actions: [first.actionId] });
  expect(await object.scheduled()).toEqual([nudge(second.start), nudge(late.start)]);
  await object.setAgreed([late.start], [late.taskId]);
  const sends = apns(200);
  vi.setSystemTime(late.start + 15 * minute);
  await object.alarm();
  expect(sends).toHaveBeenCalledTimes(1);
});

it("個別の合意がない枠は仮案や別時刻の承認では鳴らず、承認した時刻だけ予約する", async () => {
  const { object } = await setup();
  const work = { ...first, agreed: false, mustToday: true };
  const outlooks = [{ taskId: work.taskId, dueAt: start + 240 * minute, todayMinutes: 25, outlook: "tight" as const }];
  await object.setRules(rules({ morningMinutes: null, ladder: { plan: { date, blocks: [work], outlooks } } }));
  const nudges = async () => (await object.scheduled()).filter(call => call.kind === "nudge");
  await object.dayStarts(date, 1, "draft", [], none);
  expect(await nudges()).toEqual([]);
  await object.dayStarts(date, 2, "approve", [{ ...work, start: work.start + minute }], none);
  expect(await nudges()).toEqual([]);
  await object.dayStarts(date, 3, "approve-original", [work], none);
  expect(await nudges()).toHaveLength(1);
});

it("工程の指定がない旧予約でも、タスク別の取り下げは他の約束を止めない", async () => {
  const { object } = await setup();
  await object.setRules(rules({ morningMinutes: null }));
  await object.setQuestion(start + DAY, start);
  await object.dayStarts(date, 1, "draft", [], none);
  expect(await object.scheduled()).toEqual([nudge(first.start), nudge(second.start)]);
  const removed = { ...none, actions: [first.actionId] };
  await object.dayStarts(date, 1, "remove-step", undefined, { ...removed, actionTasks: { [first.actionId]: first.taskId } });
  await object.dayStarts(date, 2, "remove-step", [], removed);
  expect(await object.scheduled()).toEqual([nudge(second.start)]);
  await object.dayStarts(date, 3, "remove-task", [], { ...removed, tasks: [second.taskId] });
  expect(await object.scheduled()).toEqual([]);
});
