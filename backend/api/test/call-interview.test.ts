import { afterEach, expect, it, vi } from "vitest";
import { AI_CONSENT_VERSION } from "../src/ai-consent";
import type { CallVariables } from "../src/call-context";
import { fakeScheduler } from "./fake-scheduler";
import { fakeDb, request, userId } from "./group-request";
import { context, day, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

const item = (kind: string, statement: string, structured: object | null = null) =>
  ({ ...context(kind, structured ?? {}), statement, structured: structured as object });
const way = item("work_style", "見出しを決めてから書く");
const project = item("project", "卒業研究を進めている");
const evening = item("routine", "火曜の夜はバイト", { weekdays: [3], startMinute: 1080, endMinute: 1320 });
const untimed = item("commitment", "歯医者に行く");

async function start(items: ReturnType<typeof item>[], { consent = true, kind = "manual", supportsInterview = true, since = null as string | null } = {}) {
  const { profile, calls } = server(items);
  Object.assign(profile, { agent_input_since: since }, consent ? { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: day.now } : { ai_consent_version: null, ai_consent_at: null });
  const response = await request("POST", "/v1/calls", { kind, ...day, supportsInterview }, { bindings: fakeScheduler().bindings });
  expect(response.status).toBe(201);
  const call: { variables: CallVariables; interview: { id: string }[] } = await response.json();
  return { ...call, saved: calls[0] };
}

it("はじめての通話では、声で答えられる候補を計画への影響が大きい順に確かめる", async () => {
  const { variables, interview, saved } = await start([way, untimed, project, evening]);
  expect(interview.map(i => i.id)).toEqual([evening.id, project.id, way.id]);
  expect(variables.interview).toBe("1. 火曜の夜はバイト / 2. 卒業研究を進めている / 3. 見出しを決めてから書く");
  expect(variables.opening_line).toContain("「火曜の夜はバイト」、これで合ってる？");
  expect(variables.question_text).toBe("なし");
  expect(saved?.day_question).toBeUndefined();
});

it("端末がすぐ使う物は聞かず、設定より前に届いた物と推測だけを聞く", async () => {
  const said = { ...way, id: crypto.randomUUID(), basis: "user_said" };
  const old = { ...said, id: crypto.randomUUID(), created_at: instant("06:00") };
  expect((await start([said, old, project], { since: instant("08:00") })).interview.map(i => i.id)).toEqual([project.id, old.id]);
  expect((await start([said], {})).interview).toHaveLength(1);
});

it("確かめるのは5つまで", async () => {
  const { interview } = await start(Array.from({ length: 7 }, (_, i) => item("project", `仕事${String(i)}`)));
  expect(interview).toHaveLength(5);
});

it.each([
  ["AI に渡す同意がない", { consent: false }],
  ["鳴らした通話", { kind: "morning" }],
  ["答えを受け取れない版", { supportsInterview: false }],
])("%sときは確かめない", async (_, options) => {
  const { variables, interview } = await start([way], options);
  expect(interview).toEqual([]);
  expect(variables.interview).toBe("なし");
  expect(variables.opening_line).not.toContain(way.statement);
});

it("前に話したことがあれば、1問だけの通話に戻る", async () => {
  const { db, profile } = server([way]);
  Object.assign(profile, { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: day.now });
  const respond = db.getMockImplementation();
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_calls") && url.searchParams.get("summary") === "neq." && respond) {
      return Response.json([{ id: crypto.randomUUID(), kind: "manual", started_at: instant("08:00"), ended_at: instant("08:10"),
        summary: "話した", conversation_id: null }]);
    }
    return respond?.(url, init) ?? Response.json([]);
  });
  const response = await request("POST", "/v1/calls", { kind: "manual", ...day, supportsInterview: true }, { bindings: fakeScheduler().bindings });
  expect(await response.json()).toMatchObject({ interview: [], variables: { interview: "なし" } });
});

it("届いた物をすぐ使う設定は、入れ直した時刻から始まる", async () => {
  const row: Record<string, unknown> = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: null,
    evening_call_minutes: null, metric_sources: {}, onboarded_at: null, agent_input_since: "2026-12-01T00:00:00+00:00",
  };
  fakeDb().mockImplementation((url, init) => {
    if (!url.pathname.endsWith("/fm_profiles")) return Response.json([]);
    if (init.method === "PATCH" && typeof init.body === "string") Object.assign(row, JSON.parse(init.body));
    return Response.json([row]);
  });
  const since = async (usesAgentInput: unknown) => {
    const response = await request("PUT", "/v1/me", { usesAgentInput });
    const body: { profile?: { agent_input_since: string | null } } = await response.json();
    return response.status === 200 ? body.profile?.agent_input_since : response.status;
  };
  expect(await since(false)).toBeNull();
  const before = Date.now();
  expect(Date.parse(String(await since(true)))).toBeGreaterThanOrEqual(before);
  expect(await since("true")).toBe(400);
});
