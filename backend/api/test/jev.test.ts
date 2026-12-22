import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AppEnv } from "../src/auth";
import { Db } from "../src/db";
import type { BusyInterval, CallKind } from "../src/models";
import { calls } from "../src/routes/calls";
import { AI_CONSENT_VERSION } from "../src/routes/profile";
import { fakeScheduler } from "./fake-scheduler";
import { chooseRing } from "../src/ring-decision";
import { ringAnswer, rules } from "./ring-support";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const now = "2026-12-15T09:00:00+09:00";
const model = "jev-1.13.0";
const probabilities = { confirm_all: 0.05, one_only: 0.9, reduce: 0.05 };
const answer = (overrides: object = {}) => ({
  model, answers: { style: { type: "choice", probabilities, choice: "one_only", confidence: 0.85, ...overrides } },
});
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
  agreements?: object[]; results?: object[];
  kind?: CallKind; consent?: string | null; key?: string; level?: string; history?: object[]; version?: string;
  reply?: () => Response; sleepBand?: string; offerRest?: boolean; at?: string; eveningRows?: object[];
} = {}) {
  const userId = crypto.randomUUID();
  const kind = options.kind ?? "morning";
  const profile = {
    user_id: userId, display_name: "架空の呼び名", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
    morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
    ai_consent_version: options.consent === undefined ? AI_CONSENT_VERSION : options.consent, ai_consent_at: now,
  };
  const history: URL[] = [];
  const agreementReads: URLSearchParams[] = [];
  const eveningReads: URL[] = [];
  const events: string[] = [];
  const db = new Db("https://example.invalid", "", "", (input, init) => {
    const url = new URL(input);
    const table = url.pathname.slice("/rest/v1/".length);
    if (table === "fm_calls" && url.searchParams.get("select")?.includes("fm_call_items")) {
      agreementReads.push(url.searchParams);
      return Promise.resolve(Response.json([{ fm_call_items: options.agreements ?? [] }]));
    }
    if (table === "fm_tasks" && url.searchParams.get("select")?.includes("planned_minutes") && !url.searchParams.get("select")?.includes("fm_placements(")) {
      agreementReads.push(url.searchParams);
      return Promise.resolve(Response.json(options.results ?? []));
    }
    if (table === "rpc/fm_record_day_decision") events.push("record");
    if (table === "fm_tasks" && url.searchParams.get("select")?.includes("fm_placements(")) {
      eveningReads.push(url);
      events.push("history");
      return Promise.resolve(Response.json(options.eveningRows ?? []));
    }
    if (table === "fm_tasks" && url.searchParams.get("select")?.includes("fm_focus_sessions")) {
      history.push(url);
      return Promise.resolve(Response.json(options.history ?? []));
    }
    const rows: Record<string, object[]> = {
      fm_profiles: [profile], fm_tasks: [task],
      fm_condition_daily: [{ day: "2026-12-15", level: options.level ?? "steady", score: 67, recovery_band: "low", sleep_band: options.sleepBand }],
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
    return Promise.resolve(options.reply ? options.reply() : Response.json(answer()));
  });
  vi.stubGlobal("fetch", upstream);
  const response = await app.request("/v1/calls", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ now: options.at ?? now, kind, offerRest: options.offerRest, events: options.events ?? [], localMemories: ["架空の記憶"],
      future: { through: "2026-12-17", busy: [] } }),
  }, { TIME_ZONE: "Asia/Tokyo", ...fakeScheduler().bindings, TYPESAFE_API_KEY: options.key ?? "fixture", JEV_MODEL: options.version });
  expect(response.status).toBe(201);
  const { variables } = z.object({ variables: z.object({
    call_goal: z.string(), proposed_plan: z.string(), opening_line: z.string(), schedule: z.string(), deadline_risk: z.string(),
  }) }).parse(await response.json());
  const sent = upstream.mock.calls.filter(([url]) => !url.startsWith("https://api.elevenlabs.io/"));
  return { sent, history, eveningReads, agreementReads, events, ...variables };
}

it("前の通話で承認した時刻と同じタスクの終了記録から休止を引き、進行の選択には渡さない", async () => {
  const at = "2026-12-15T10:00:00+09:00";
  const agreements = [{ title: task.title, start_at: now, task_id: task.id }];
  const focus = { started_at: now, ended_at: "2026-12-15T09:45:00+09:00", planned_minutes: 25, paused_seconds: 300 };
  const read = (changes: object) => start({ at, agreements, results: [{ ...task, fm_focus_sessions: [{ ...focus, ...changes }] }] });
  const result = await read({});
  const [call, tasks] = result.agreementReads;
  expect(call?.get("fm_call_items.accepted")).toBe("is.true");
  expect(call?.get("ended_at")).toBe("lte.2026-12-15T01:00:00.000Z");
  expect(call?.get("limit")).toBe("1");
  expect(tasks?.get("planned_at")).toBe("in.(2026-12-15T00:00:00.000Z)");
  expect(tasks?.get("fm_focus_sessions.ended_at")).toBe("lte.2026-12-15T01:00:00.000Z");
  expect(result.opening_line).toBe("今日9時の「架空の課題」は25分の予定で、集中の記録は40分やったで。今日10時から25分、始めてええ？");
  expect(result.call_goal).toContain("集中の記録は40分");
  expect(result.call_goal).not.toContain(task.id);
  expect(result.sent[0]?.[1].body).not.toMatch(/架空|planned_minutes|paused_seconds|40分/u);
  for (const change of [{ ended_at: null }, { ended_at: "2026-12-15T10:01:00+09:00" }, { started_at: "2026-12-15T08:29:00+09:00" }]) {
    expect((await read(change)).opening_line).not.toMatch(/集中の記録|手つかず|やってない/u);
  }
  const sameTitle = { ...task, id: crypto.randomUUID(), fm_focus_sessions: [focus] };
  expect((await start({ at, agreements, results: [sameTitle] })).opening_line).not.toContain("集中の記録");
  const added = [{ title: task.title, start_at: now, task_id: null }];
  expect((await start({ at, agreements: added, results: [sameTitle] })).opening_line).toContain("集中の記録は40分");
  expect((await start({ at, agreements: added, results: [sameTitle, { ...sameTitle, id: task.id }] })).opening_line).not.toContain("集中の記録");
  for (const kind of ["manual", "nudge"] as const) expect((await start({ kind, agreements, at })).agreementReads).toEqual([]);
});

it("午前1時の夜の通話では前日4時からの実績と未完了の配置を再計画の前に読み、外部の進行選択には載せない", async () => {
  const result = await start({ kind: "evening", at: "2026-12-16T01:00:00+09:00", eveningRows: [{
    id: task.id, fm_placements: [{ step_id: task.fm_task_steps[0]?.id, placed_at: now, agreed: true, planned_minutes: 25 }], fm_focus_sessions: [],
  }] });
  expect(result.events).toEqual(["history", "record"]);
  const query = result.eveningReads[0]?.searchParams;
  expect(query?.get("status")).toBe("eq.open");
  expect(query?.get("fm_placements.plan_date")).toBe("eq.2026-12-15");
  expect(query?.get("fm_placements.agreed")).toBe("eq.true");
  expect(query?.get("fm_placements.outcome")).toBe("eq.pending");
  expect(query?.get("fm_placements.placed_at")).toBe("lt.2026-12-15T16:00:00.000Z");
  expect(query?.getAll("fm_focus_sessions.started_at")).toEqual(["gte.2026-12-14T19:00:00.000Z", "lte.2026-12-15T16:00:00.000Z"]);
  expect(result.call_goal).toContain("「架空の課題」（残り4個、次は「架空の手順」）");
  expect(result.call_goal).toContain("先に起きたあとの開始時刻と個数");
  expect(result.call_goal).toMatch(/次の開始候補は2026-12-16 \d{2}:\d{2}/u);
  expect(result.opening_line).toContain("起きたあと");
  expect(result.call_goal).not.toContain("明日");
  expect(result.call_goal).not.toContain(task.id);
  expect(result.sent[0]?.[1].body).not.toContain(task.title);
});

it.each(["morning", "manual", "checkin", "nudge"] as const)("%s は夜の振り返りを読み込まない", async kind => {
  expect((await start({ kind })).eveningReads).toEqual([]);
});

it("中断だけでも提案でき、履歴を読めないときは進み具合を推測しない", async () => {
  const kind = "evening";
  const eveningRows = [{ id: task.id, fm_placements: [], fm_focus_sessions: [{
    step_id: task.fm_task_steps[1]?.id, started_at: "2026-12-15T08:00:00+09:00", ended_at: now, completed: false,
  }] }];
  expect((await start({ kind, eveningRows, at: "2026-12-15T21:00:00+09:00" })).call_goal).toContain("「架空の課題」の続き");
  expect((await start({ kind, eveningRows: [{}] })).call_goal).toEqual((await start({ kind })).call_goal);
});

it("合意の30分前から5分後までの実績を区分にし、次の1つだけ相談する", async () => {
  const history = ["08:30", "09:05", "09:06"].map((clock) => ({
    planned_at: "2026-12-14T09:00:00+09:00", fm_focus_sessions: [{ started_at: "2026-12-14T" + clock + ":00+09:00" }],
  }));
  const result = await start({ history });
  expect(result.history[0]?.searchParams.getAll("planned_at")).toEqual(["gte.2026-12-08T00:00:00.000Z", "lte.2026-12-14T23:55:00.000Z"]);
  expect(result.call_goal).toContain("次の1つだけ");
  expect(result.call_goal).toContain("「架空の課題」");
  expect(result.call_goal).toContain("今日はこの数でいけそう？");
  expect(result.proposed_plan.split(" / ")).toHaveLength(1);
  expect(result.deadline_risk).toBe("締切が迫っているものはない");
  expect(result.sent).toHaveLength(1);
  const [url, init] = result.sent[0] ?? [];
  expect(url).toBe("https://api.typesafe.ai/v1/systemone");
  expect(init).toMatchObject({ method: "POST", redirect: "error" });
  if (typeof init?.body !== "string") throw new Error("missing_body");
  const body: unknown = JSON.parse(init.body);
  expect(body).toMatchObject({ model, questions: { style: { type: "choice" } } });
  expect(z.object({ state: z.unknown() }).parse(body).state).toEqual({
    kind: "morning", period: "morning", open_tasks: "1-3", due_48h: "1", focus_blocks: "4-7",
    agreed_today: "yes", on_time_7d: "sometimes", plan_load: "moderate", deadline_risk: "on_track",
  });
  expect(init.body).not.toMatch(/架空|睡眠|体調|condition|recovery|sleep|2026|09:00|67/);
  expect(init.body).not.toContain(taskId);
  expect(init.body).not.toMatch(/:\s*\d/u);
});

it("作業を1件に絞る朝も、休息は別に1回だけ提案し本人の返事を待つ", async () => {
  const result = await start({ sleepBand: "low" });
  expect(result.call_goal).toContain("休息の案");
  expect(result.call_goal).toContain("受け入れたときだけ");
  expect(result.proposed_plan.split(" / ")).toHaveLength(1);
  expect(result.sent[0]?.[1].body).not.toMatch(/sleep|休息|low/);
});

it("睡眠時刻がなくても端末の印で休息を提案し、印はJevに渡さない", async () => {
  const result = await start({ offerRest: true });
  expect(result.call_goal).toContain("休息の案");
  expect(result.sent[0]?.[1].body).not.toMatch(/offerRest|sleep|休息/);
});

it("境界の0.75は採用し、数を絞っても第一声の用件は変えない", async () => {
  const result = await start({ reply: () => Response.json(answer({
    choice: "reduce", confidence: 0.75, probabilities: { confirm_all: 1 / 12, one_only: 1 / 12, reduce: 5 / 6 },
  })) });
  expect(result.opening_line).toBe("「架空の課題」は今日が締切、残り1時間40分ぶんやで。今日9時から25分、始めてええ？");
  expect(result.opening_line).toBe((await start()).opening_line);
  expect(result.call_goal).toContain("数を減らす");
  expect(result.proposed_plan.split(" / ")).toHaveLength(2);
});

it.each([
  answer({ confidence: 0.7, probabilities: { confirm_all: 0.1, one_only: 0.8, reduce: 0.1 } }),
  answer({ choice: "other" }), answer({ choice: "reduce" }), answer({ confidence: 0.99 }),
  answer({ probabilities: { one_only: 0.9, reduce: 0.1 } }),
  answer({ probabilities: { ...probabilities, unknown: 0 } }),
  answer({ probabilities: { ...probabilities, reduce: 0.3 } }),
  { ...answer(), model: "jev-latest" },
])("確からしさ不足・不正な応答は朝の既定に戻す (%#)", async (value) => {
  const result = await start({ reply: () => Response.json(value) });
  expect(result.sent).toHaveLength(1);
  expect(result.call_goal).toContain("1つずつ");
  expect(result.proposed_plan.split(" / ")).toHaveLength(4);
});

it("予定の名前は同意後の通話にだけ渡し、進行を選ぶ Jev には送らない", async () => {
  const events = [{ start: "2026-12-15T13:00:00+09:00", end: "2026-12-15T14:30:00+09:00", title: "ゼミ" }];
  const current = await start({ events });
  expect(current.schedule).toBe("13:00-14:30 ゼミ");
  expect(current.sent).toHaveLength(1);
  expect(current.sent[0]?.[1].body).not.toContain("ゼミ");
  const previous = await start({ events, consent: "ai-v1" });
  expect(previous.schedule).toBe("13:00-14:30");
  expect(previous.sent).toEqual([]);
});

it.each([{ consent: null }, { consent: "old" }, { key: "" }, { version: "jev-latest" }])("許可や設定が足りないときは履歴も読まない (%#)", async (options) => {
  const result = await start(options);
  expect(result.history).toEqual([]);
  expect(result.sent).toEqual([]);
  expect(result.call_goal).toContain("1つずつ");
});

it("余裕が少ない日は数を減らし、取りかかりは常に1件、手動は本人の用件を聞く", async () => {
  const low = await start({ level: "low" });
  expect(low.sent).toEqual([]);
  expect(low.call_goal).toContain("数を減らす");
  expect(low.proposed_plan.split(" / ")).toHaveLength(2);
  const nudge = await start({ kind: "nudge", level: "low" });
  expect(nudge.call_goal).toContain("合意した時刻");
  expect(nudge.proposed_plan.split(" / ")).toHaveLength(1);
  expect(nudge.sent).toEqual([]);
  expect((await start({ kind: "manual" })).sent).toEqual([]);
});

it("2.5秒で打ち切り、履歴なしは unknown、checkin は1件に戻す", async () => {
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const result = await start({ kind: "checkin", reply: () => { controller.abort(); throw new Error("private"); } });
  expect(timeout).toHaveBeenCalledWith(2500);
  expect(result.sent[0]?.[1].signal).toBe(controller.signal);
  expect(result.sent[0]?.[1].body).toContain('"on_time_7d":"unknown"');
  expect(result.proposed_plan.split(" / ")).toHaveLength(1);
  expect(log.mock.calls).toEqual([["TypeSafe", "systemone", 0]]);
});

it.each([
  () => new Response("private", { status: 503 }),
  () => new Response(" ".repeat(65536) + JSON.stringify(answer())),
  () => Response.json(answer(), { headers: { "content-length": "65537" } }),
])("失敗・過大な応答でも通話を返し再試行しない (%#)", async (reply) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const result = await start({ kind: "evening", reply });
  expect(result.sent).toHaveLength(1);
  expect(result.call_goal).toContain("今日できたこと");
  if (reply().status === 503) expect(log.mock.calls).toEqual([["TypeSafe", "systemone", 503]]);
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
