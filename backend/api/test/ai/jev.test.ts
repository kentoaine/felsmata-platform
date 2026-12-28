import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../../src/auth";
import { Db } from "../../src/db";
import type { BusyInterval, CallKind } from "../../src/models";
import { calls } from "../../src/routes/calls";
import { AI_CONSENT_VERSION } from "../../src/ai/ai-consent";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { chooseRing } from "../../src/calls/scheduling/ring-decision";
import { ringAnswer, rules } from "../calls/scheduling/ring-support";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const now = "2026-12-15T09:00:00+09:00";
const taskId = crypto.randomUUID();
const task = {
  id: taskId, title: "架空の課題", goal: "", source: "manual", status: "open", load: "normal", planned_at: now,
  due_at: "2026-12-15T21:00:00+09:00", category_id: null, created_at: now, completed_at: null, decompose_failed: false,
  fm_task_steps: Array.from({ length: 4 }, (_, position) => ({
    id: crypto.randomUUID(), position, task_id: taskId, title: "架空の手順", minutes: 25, done_at: null,
  })),
};

async function start(options: {
  events?: BusyInterval[];
  kind?: CallKind; consent?: string | null; key?: string; version?: string;
} = {}) {
  const userId = crypto.randomUUID();
  const kind = options.kind ?? "morning";
  const profile = {
    user_id: userId, display_name: "架空の呼び名", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
    morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
    ai_consent_version: options.consent === undefined ? AI_CONSENT_VERSION : options.consent, ai_consent_at: now,
  };
  const history: URL[] = [];
  const events: string[] = [];
  const db = new Db("https://example.invalid", "", "", (input, init) => {
    const url = new URL(input);
    const table = url.pathname.slice("/rest/v1/".length);
    if (table === "rpc/fm_record_day_decision") events.push("record");
    if ((table === "fm_tasks" || table === "fm_calls") && /fm_call_items|fm_focus_sessions|fm_placements/u.test(url.searchParams.get("select") ?? "")) {
      history.push(url);
    }
    const rows: Record<string, object[]> = {
      fm_profiles: [profile], fm_tasks: [task],
      fm_condition_daily: [{ day: "2026-12-15", level: "steady", score: 67, recovery_band: "low" }],
      fm_calls: init.method === "GET" ? [] : [
        { id: crypto.randomUUID(), kind, conversation_id: null, started_at: now, ended_at: null, summary: "" },
      ],
    };
    return Promise.resolve(Response.json(rows[table] ?? []));
  });
  const app = new Hono<AppEnv>().use("*", async (c, next) => {
    c.set("db", db);
    c.set("user", { userId, accessToken: "" });
    await next();
  }).route("/v1", calls);
  const upstream = vi.fn((url: string, init: RequestInit) => {
    if (url.startsWith("https://api.elevenlabs.io/")) return Promise.resolve(Response.json({ token: "" }));
    if (init.method !== "POST") throw new Error("unexpected_method");
    return Promise.resolve(Response.json({}, { status: 503 }));
  });
  vi.stubGlobal("fetch", upstream);
  const response = await app.request("/v1/calls", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ now, kind, events: options.events ?? [], localMemories: ["架空の記憶"],
      future: { through: "2026-12-17", busy: [] } }),
  }, { TIME_ZONE: "Asia/Tokyo", ...fakeScheduler().bindings, TYPESAFE_API_KEY: options.key ?? "fixture", JEV_MODEL: options.version });
  expect(response.status).toBe(201);
  const { variables } = z.object({ variables: z.object({
    call_goal: z.string(), proposed_plan: z.string(), opening_line: z.string(), schedule: z.string(), deadline_risk: z.string(),
  }) }).parse(await response.json());
  const sent = upstream.mock.calls.filter(([url]) => !url.startsWith("https://api.elevenlabs.io/"));
  return { sent, history, events, ...variables };
}

it.each(["morning", "evening", "manual", "checkin", "nudge"] as const)("%s は外部の進行選択を使わず、手元の計画から冒頭を作る", async kind => {
  const result = await start({ kind });
  expect(result.sent).toEqual([]);
  expect(result.history).toEqual([]);
  expect(result.events).toEqual(["record"]);
  expect(result.call_goal).toContain("分かっていることは聞き返さない");
  if (kind === "evening") expect(result.opening_line).toBe("いま残っとる作業は1件やよ。");
  else expect(result.opening_line).toMatch(/^[^？?]*[\d「][^？?]*？$/u);
  expect(result.opening_line).not.toMatch(/聞いとるよ|架空の課題|相談/u);
});

it("予定の名前は同意後も通話や Jev に渡さない", async () => {
  const events = [{ start: "2026-12-15T13:00:00+09:00", end: "2026-12-15T14:30:00+09:00", title: "ゼミ" }];
  const current = await start({ events });
  expect(current.schedule).toBe("13:00-14:30");
  expect(current.sent).toEqual([]);
  const previous = await start({ events, consent: "ai-v1" });
  expect(previous.schedule).toBe("13:00-14:30");
  expect(previous.sent).toEqual([]);
});

it.each([{ consent: null }, { consent: "old" }, { key: "" }, { version: "jev-latest" }])("許可や設定が足りないときは履歴も読まない (%#)", async (options) => {
  const result = await start(options);
  expect(result.history).toEqual([]);
  expect(result.sent).toEqual([]);
  expect(result.call_goal).toContain("本人の話を聞く");
});

it("着信の質問は区分だけを送り、起床・予定・観測の時刻や名前、健康の語を含めない", async () => {
  const api = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(Response.json(ringAnswer("notify"))));
  vi.stubGlobal("fetch", api);
  const config = rules({
    aiConsent: true, wakeMinutesByWeekday: [420, 495, 450, 450, 450, 450, 480],
    place: { label: "work", observedAt: "2026-12-15T08:00:00+09:00" },
    busy: [{ start: "2026-12-15T09:15:00+09:00", end: "2026-12-15T10:30:00+09:00" }],
  });
  const choice = await chooseRing({ TYPESAFE_API_KEY: "fixture" }, config, "morning", "2026-12-15", Date.parse(now),
    [true, false, true, false, false], "sleeping");
  expect(choice).toBe("notify");
  expect(api).toHaveBeenCalledOnce();
  const [url, init] = api.mock.calls[0] ?? [];
  expect(url).toBe("https://api.typesafe.ai/v1/systemone");
  if (typeof init?.body !== "string") throw new Error("missing_body");
  const payload = z.object({ state: z.unknown(), questions: z.unknown() }).parse(JSON.parse(init.body));
  const questions = z.strictObject({ ring: z.object({
    type: z.literal("choice"), criteria: z.record(z.enum(["ring", "notify", "skip"]), z.string().min(1)),
  }) });
  expect(questions.safeParse(payload.questions).success).toBe(true);
  expect(payload.state).toEqual({
    call_kind: "morning", day_type: "weekday", wake_offset: "30m_to_90m", place: "work", place_freshness: "fresh",
    until_next_event: "under_20m", recent_answer_rate: "rarely", last_missed_reason: "not_awake", missed_streak: "2+",
  });
  expect(init.body).not.toMatch(/架空|睡眠|体調|condition|recovery|sleep|2026|09:00|Asia|Tokyo|:\s*\d/u);
});

it("夜の判断は日をまたいでも元の曜日で、時刻の代わりに区分を渡す", async () => {
  const api = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(Response.json(ringAnswer("skip"))));
  vi.stubGlobal("fetch", api);
  const config = { ...rules({ aiConsent: true, place: { label: "away", observedAt: now } }), wakeMinutes: 420 };
  const at = Date.parse("2026-12-21T01:00:00+09:00");
  expect(await chooseRing({ TYPESAFE_API_KEY: "fixture" }, config, "evening", "2026-12-20", at, [])).toBe("skip");
  const body = api.mock.calls[0]?.[1].body;
  if (typeof body !== "string") throw new Error("missing_body");
  expect(JSON.parse(body)).toMatchObject({ state: {
    call_kind: "evening", day_type: "weekend", wake_offset: "over_90m", place: "away", place_freshness: "stale",
    until_next_event: "none", recent_answer_rate: "unknown", last_missed_reason: "none", missed_streak: "0",
  } });
});
