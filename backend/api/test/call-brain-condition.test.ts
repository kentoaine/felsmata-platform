import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { fakeScheduler } from "./fake-scheduler";
import { request } from "./group-request";
import { day, server } from "./question-api";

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

it("従来の入力は余裕を未取得とする文も冒頭も変えない", async () => {
  server().tasks.length = 0;
  const old = await start();
  expect(old.condition_note).toBe("今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。");
  expect(old.opening_line).toBe("聞いとるよ。");
});
