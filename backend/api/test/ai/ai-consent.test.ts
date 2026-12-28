import { afterEach, expect, it, vi } from "vitest";
import { profileRow } from "../../src/models";
import { AI_CONSENT_VERSION, hasAIConsent } from "../../src/ai/ai-consent";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeDb, request, userId } from "../groups/group-request";
import { day, readPlan, server } from "../planning/question-api";
import { env, rules, scheduler, start } from "../calls/scheduling/ring-support";
import { instant } from "../planning/student-day";

afterEach(() => { vi.unstubAllGlobals(); });

const consent = { ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: "2026-12-15T10:01:00+09:00" };
const profile = {
  user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450,
  morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
};

it("既存の機能には ai-v2 と ai-v3 で有効な同意時刻が要る", () => {
  expect(AI_CONSENT_VERSION).toBe("ai-v3");
  expect(hasAIConsent({})).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_at: null })).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_at: "infinity" })).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_version: "ai-v1" })).toBe(false);
  expect(hasAIConsent({ ...consent, ai_consent_version: "ai-v2" })).toBe(true);
  expect(hasAIConsent({ ...consent, ai_consent_version: "ai-v3" })).toBe(true);
  expect(hasAIConsent({ ...consent, ai_consent_version: "ai-v4" })).toBe(false);
});

const place = { kind: "work", name: "架空校舎" };
const events = [
  { start: instant("08:00"), end: instant("09:00"), title: "授業" },
  { start: instant("11:00"), end: instant("12:00"), title: "会議" },
];
const locations = [
  { source: "滞在", input: { ...day, events, places: [{ ...place, start: instant("09:00"), end: instant("11:00") }] } },
  { source: "前後の予定", input: { ...day, events: events.map(event => ({ ...event, place })) } },
];
const permissions = [
  { version: "未同意", profile: {}, allowed: false },
  { version: "旧版", profile: { ...consent, ai_consent_version: "ai-v1" }, allowed: false },
  { version: "ai-v2", profile: { ...consent, ai_consent_version: "ai-v2" }, allowed: true },
  { version: "現行版", profile: consent, allowed: true },
];

it.each(permissions.flatMap(permission => locations.map(input => ({ ...permission, ...input }))))(
  "$version のとき $source の場所を計画と通話で同じように扱い、予定の時刻は保つ",
  async ({ allowed, profile, input }) => {
    const state = server();
    Object.assign(state.profile, profile);
    const plan = await readPlan(input);
    const response = await request("POST", "/v1/calls", { ...input, kind: "manual" }, {
      bindings: { ...fakeScheduler().bindings, ELEVENLABS_API_KEY: "fixture", ELEVENLABS_AGENT_ID: "agent_1" },
    });
    expect(response.status).toBe(201);
    const { variables } = await response.json<{ variables: Record<string, string> }>();
    expect(variables.proposed_plan).toContain(state.node.title);
    expect(JSON.stringify(variables)).not.toContain(place.name);
    expect(plan.blocks.length).toBeGreaterThan(0);
    expect({
      events: plan.events, place: plan.blocks[0]?.where?.kind, callPlace: variables.proposed_plan?.includes("学校・職場"),
    }).toEqual({ events: allowed ? input.events : events, place: allowed ? "work" : undefined, callPlace: allowed });
  },
);

it("朝夜の電話の自動・指定・停止をプロフィールに別々に保存する", async () => {
  let row = { ...profile, morning_call_auto: true, evening_call_auto: true };
  fakeDb().mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_categories")) return Response.json([]);
    if (init.method === "PATCH" && typeof init.body === "string") row = { ...row, ...JSON.parse(init.body) as object };
    return Response.json([row]);
  });
  const save = async (patch: object) => (await request("PUT", "/v1/me", patch)).json();
  expect(await save({ morningCallMinutes: 480, morningCallAuto: false })).toMatchObject({
    profile: { morning_call_minutes: 480, morning_call_auto: false },
  });
  expect(await save({ morningCallAuto: true })).toMatchObject({ profile: { morning_call_minutes: 480, morning_call_auto: true } });
  expect(await save({ morningCallMinutes: null })).toMatchObject({ profile: { morning_call_minutes: null, morning_call_auto: true } });
  expect(await save({ eveningCallMinutes: 1320, eveningCallAuto: true })).toMatchObject({
    profile: { evening_call_minutes: 1320, evening_call_auto: true },
  });
  expect(await save({ eveningCallMinutes: null })).toMatchObject({ profile: { evening_call_minutes: null, evening_call_auto: true } });
  expect(await save({ eveningCallMinutes: 1500 })).toMatchObject({ profile: { evening_call_minutes: 1500, evening_call_auto: false } });
  expect(await save({ eveningCallAuto: true })).toMatchObject({ profile: { evening_call_minutes: 1500, evening_call_auto: true } });
  expect(await save({ eveningCallAuto: false })).toMatchObject({ profile: { evening_call_auto: false, morning_call_auto: true } });
});

it.each([undefined, "ai-v1", "ai-v4", "old"])("版が違う同意は保存しない (%s)", async (version) => {
  const db = fakeDb();
  const response = await request("PUT", "/v1/me", { aiConsent: { enabled: true, version } });
  expect(response.status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it.each(["ai-v2", "ai-v3"])("本人の選んだ %s の同意を記録し、別の設定では変えず、版なしでも取り消せる", async version => {
  const db = fakeDb();
  let row = profile;
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_categories")) return Response.json([]);
    if (init.method === "PATCH") {
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      if (typeof init.body !== "string") throw new Error("missing_patch");
      row = { ...row, ...JSON.parse(init.body) as object };
    }
    return Response.json([row]);
  });
  const { object, values } = scheduler(await env("REVOKE"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const save = (aiConsent: object) => request("PUT", "/v1/me", { aiConsent }, { bindings });
  const granted = await save({ enabled: true, version });
  expect(granted.status).toBe(200);
  expect(hasAIConsent(profileRow.parse(row))).toBe(true);
  await request("PUT", "/v1/me", { wakeMinutes: 480 });
  expect(await (await request("GET", "/v1/me")).json()).toMatchObject({
    profile: { ai_consent_version: version, wake_minutes: 480 },
  });
  await object.setRules(rules({ aiConsent: true, place: { label: "work", observedAt: new Date(start).toISOString() } }));
  const revoked = await save({ enabled: false });
  expect(await revoked.json()).toMatchObject({ profile: { ai_consent_version: null, ai_consent_at: null } });
  expect(values.get("rules")).toMatchObject({ aiConsent: false });
  expect(values.get("rules")).not.toHaveProperty("place");
});
