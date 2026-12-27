import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { fakeScheduler } from "../scheduling/fake-scheduler";
import { request } from "../../groups/group-request";
import { day, server } from "../../planning/question-api";

afterEach(() => { vi.unstubAllGlobals(); });

async function start(signals?: object) {
  const result = await request("POST", "/v1/calls", { ...day, kind: "morning", capacity: signals }, fakeScheduler());
  expect(result.status).toBe(201);
  return z.object({ variables: z.record(z.string(), z.string()) }).parse(await result.json()).variables;
}

it("新しい余力の入力からは段階の定型文だけを渡し、点数・倍率・理由・不確かさを変数に出さない", async () => {
  server().tasks.length = 0;
  const signals = {
    version: 1, sleep: { nights: 7, lastNight: 10, debt: 20 }, recovery: { days: 30, hrv: 23, restingHeartRate: 26 },
    subjective: { level: "tired", at: day.now }, ease: true,
  };
  const first = await start(signals);
  expect(first.condition_note).toBe("今日の余裕の目安は低め。余裕の目安や理由も話さず、体調やその原因は断定しない。");
  expect(JSON.stringify(first)).not.toMatch(/(?:sleep_|self_tired|recovery_|lastNight|debt|regularity|hrv|restingHeartRate|subjective|basis|uncertain|cognitive|physical|睡眠|回復|心拍|低下|倍率|幅が)/u);
  const other = await start({
    ...signals, sleep: { nights: 8, lastNight: 9, debt: 18 }, recovery: { days: 27, hrv: 24, restingHeartRate: 25 },
  });
  expect(other).toEqual(first);
});

it("従来の入力でも余裕を未取得とし、作業がない朝は新しい用件だけ聞く", async () => {
  server().tasks.length = 0;
  const old = await start();
  expect(old.condition_note).toBe("今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。");
  expect(old.opening_line).toBe("今日の案に残っとる作業は0件やよ。足すもんある？");
  expect(old.call_brief).not.toContain("カレンダーに載っとらん予定");
});

it("従来の低い段階の理由は音声変数に送らず、端末には同じ計画とこれまでの項目を返す", async () => {
  const { db } = server();
  const handle = db.getMockImplementation();
  assert(handle);
  db.mockImplementation((url, init) => url.pathname.endsWith("/fm_condition_daily")
    ? Response.json([{ day: "2026-12-07", level: "low", score: 26, sleep_band: "low", recovery_band: "low", schedule_band: "low" }])
    : handle(url, init));
  const today = await request("POST", "/v1/plan/today", day, fakeScheduler());
  const out = await request("POST", "/v1/calls", { ...day, kind: "morning" }, fakeScheduler());
  expect([today.status, out.status]).toEqual([200, 201]);
  const plan = z.object({ decision: z.looseObject({}) }).parse(await today.json());
  const response = z.strictObject({
    callId: z.uuid(), conversationToken: z.string(), decision: z.looseObject({}),
    slotContext: z.looseObject({}), variables: z.record(z.string(), z.string()),
  }).parse(await out.json());
  expect(response.decision).toEqual(plan.decision);
  expect(response.variables.condition_note).toBe("今日の余裕の目安は低め。余裕の目安や理由も話さず、体調やその原因は断定しない。");
  expect(response.variables.condition_note).not.toMatch(/睡眠|心拍|回復|予定が/u);
});
