import { exportPKCS8, generateKeyPair } from "jose";
import { vi } from "vitest";
import type { Env } from "../../../src/env";
import { callRulesInput, type CallRulesInput } from "../../../src/calls/scheduling/schedule-input";
import { CallScheduler } from "../../../src/calls/scheduling/scheduler";

export const token = "ab".repeat(32);
export const start = Date.parse("2026-12-08T08:00:00+09:00");

async function throwawayKey(): Promise<string> {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  return exportPKCS8(privateKey);
}

export async function env(keyId: string, privateKey?: string): Promise<Env> {
  return {
    APNS_TOPIC: "com.felsmata.app",
    APNS_VOIP_TOPIC: "com.felsmata.app.voip",
    APNS_TEAM_ID: "TEAM000000",
    APNS_KEY_ID: keyId,
    APNS_PRIVATE_KEY: privateKey ?? await throwawayKey(),
  } as Env;
}

export function scheduler(bindings: Env) {
  const values = new Map<string, unknown>();
  let alarmAt: number | null = null;
  const storage = {
    get: (key: string | string[]) => {
      const result = typeof key === "string" ? values.get(key) : new Map([...values].filter(([name]) => key.includes(name)));
      return Promise.resolve(structuredClone(result));
    },
    put: (key: string | Record<string, unknown>, value?: unknown) => {
      if (typeof key === "string") values.set(key, structuredClone(value));
      else {
        for (const [name, entry] of Object.entries(key)) values.set(name, structuredClone(entry));
      }
      return Promise.resolve();
    },
    delete: (keys: string | string[]) => Promise.resolve([keys].flat().filter((key) => values.delete(key)).length),
    setAlarm: (at: number) => Promise.resolve(void (alarmAt = at)),
    deleteAlarm: () => Promise.resolve(void (alarmAt = null)),
  };
  const transaction = (run: (txn: typeof storage) => Promise<void>) => run(storage);
  const object = new CallScheduler({ storage: { ...storage, transaction } } as unknown as DurableObjectState, bindings);
  /** 無音の同期の予約。着信が1つも無い日も、朝と夜の前の1件だけが残る。 */
  const syncAt = () => (values.get("sync") as { at: number } | undefined)?.at ?? null;
  return { object, values, alarmAt: () => alarmAt, syncAt };
}

export async function schedulerWithQuestion(bindings: Env) {
  const state = scheduler(bindings);
  await state.object.setQuestion(Number.MAX_SAFE_INTEGER, 0);
  return state;
}

/** 朝 8:01、夜なし、予定なし。テストの開始時刻（12/8 8:00）の 1 分後に朝が来る。 */
export function rules(change: Partial<CallRulesInput> = {}) {
  return { onboarded: true, ringForCalls: true, ...callRulesInput.parse({
    timeZone: "Asia/Tokyo", morningMinutes: 481, eveningMinutes: null, bedtimeMinutes: 1440, busy: [], checkinAfter: [], ...change,
  }) };
}

export const DAY = 86_400_000;

export function apns(status: number, reason?: string) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    () => Promise.resolve(reason ? Response.json({ reason }, { status }) : new Response(null, { status })));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

type Answer = [status: number, reason?: string];

/** 宛先の環境（production / sandbox）ごとに答えを変える。呼ばれた宛先は calls に残る。 */
export function apnsByEnvironment(answers: Record<"production" | "sandbox", Answer>) {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url) => {
    const [status, reason] = answers[url.startsWith("https://api.sandbox.push.apple.com:443/") ? "sandbox" : "production"];
    return Promise.resolve(reason ? Response.json({ reason }, { status }) : new Response(null, { status }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export const hostsOf = (fetchMock: { mock: { calls: [string, RequestInit][] } }) =>
  fetchMock.mock.calls.map(([url]) => new URL(url).hostname);

export function ringAnswer(choice: "ring" | "notify" | "skip", override: object = {}) {
  const probabilities = { ring: 0.05, notify: 0.05, skip: 0.05, [choice]: 0.9 };
  return { model: "jev-1.13.0", answers: { ring: { type: "choice", choice, probabilities, confidence: 0.85, ...override } } };
}
