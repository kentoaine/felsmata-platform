import { afterEach, expect, it, vi } from "vitest";
import type { DayPlan } from "../../../src/planning/day-plan";
import { fakeNode } from "../../tasks/fake-task-tree";
import { request, userId } from "../../groups/group-request";
import { answer, context, day, server } from "../../planning/question-api";
import { apns, env, rules, scheduler, start, token } from "./ring-support";
import { instant } from "../../planning/student-day";
import { taskRow } from "../../tasks/task-tree-api";

const minute = 60_000;
const automatic = rules({ eveningMinutes: 1320, checkinAfter: [new Date(start + 90 * minute).toISOString()] });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("許可があっても用件が無ければ全自動着信を止め、本人が指定した着信は残す", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const pushes = apns(200);
  const { object, alarmAt, syncAt } = scheduler(await env("NOQUESTION"));
  await object.setDevice(token, "production");
  await object.setDevice(token, "production", "push");
  await object.setRules(automatic);
  await object.setAgreed([start + 20 * minute]);
  expect(await object.scheduled()).toEqual([]);
  expect(alarmAt()).toBe(syncAt());
  await object.ringTest(60);
  vi.setSystemTime(start + minute);
  await object.alarm();
  expect(pushes).toHaveBeenCalledTimes(1);
  expect((await object.status()).last?.test).toBe(true);
  expect(alarmAt()).toBe(syncAt());
});

it("期限以降に予約せず、古い計画で用件を復活させず、遅れたアラームも送らない", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const pushes = apns(200);
  const { object, alarmAt, syncAt } = scheduler(await env("EXPIRED"));
  await object.setDevice(token, "production");
  await object.setRules(automatic);
  await object.setQuestion(start + 2 * minute, start);
  expect((await object.scheduled()).map(c => c.kind)).toEqual(["morning"]);
  await object.setQuestion(0, start + 1);
  await object.setQuestion(start + 30 * minute, start);
  expect(await object.scheduled()).toEqual([]);
  await object.setQuestion(start + 2 * minute, start + 2);
  vi.setSystemTime(start + 2 * minute);
  await object.alarm();
  expect(pushes).not.toHaveBeenCalled();
  expect(alarmAt()).toBe(syncAt());
});

it("初回設定中の計画に用件があっても、旧既定の入で着信させない", async () => {
  const now = Date.parse(day.now);
  vi.useFakeTimers({ toFake: ["Date"], now });
  const { object } = scheduler(await env("ONBOARDING"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const { profile } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  profile.ring_for_calls = true;
  await object.setRules(rules({ morningMinutes: 541 }));
  const plan: DayPlan = await (await request("POST", "/v1/plan/today", day, { bindings })).json();
  expect(plan.decision.question?.contact).toBe(true);
  expect(await object.scheduled()).toEqual([]);
});

it("計画に出た1問だけで予約し、回答で残りと再試行を取り消す", async () => {
  const now = Date.parse(day.now);
  vi.useFakeTimers({ toFake: ["Date"], now });
  const { object, values, alarmAt, syncAt } = scheduler(await env("PLAN"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const { profile } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  profile.ring_for_calls = true;
  profile.onboarded_at = instant("08:00");
  await object.setRules(rules({ morningMinutes: 541 }));
  const plan: DayPlan = await (await request("POST", "/v1/plan/today", day, { bindings })).json();
  expect(alarmAt()).toBe(now + minute);
  const q = plan.decision.question;
  if (!q?.contact) throw new Error("通話の用件がない");
  expect(JSON.stringify([...values])).not.toContain(q.text);
  vi.setSystemTime(now + 1);
  expect((await answer(q, "decline", day, bindings)).status).toBe(200);
  expect(await object.scheduled()).toEqual([]);
  expect(alarmAt()).toBe(syncAt());
});

it("カードだけの2点では着信しない", async () => {
  const now = Date.parse(day.now);
  vi.useFakeTimers({ toFake: ["Date"], now });
  const { object } = scheduler(await env("CARD"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const { tasks, profile } = server([context("routine", { weekdays: [2], startMinute: 570, endMinute: 580 })]);
  profile.ring_for_calls = true;
  profile.onboarded_at = instant("08:00");
  const other = taskRow({ due_at: instant("22:00"), load: "light" });
  fakeNode(other, "確認", { minutes: 20, minutes_source: "stated", splittable: false });
  tasks.push(other);
  await object.setRules(rules({ morningMinutes: 541 }));
  const plan: DayPlan = await (await request("POST", "/v1/plan/today", day, { bindings })).json();
  expect(plan.decision.question?.contact).toBe(false);
  expect(await object.scheduled()).toEqual([]);
});
