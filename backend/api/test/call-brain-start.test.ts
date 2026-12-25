import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../src/ai-consent";
import type { StoredCall } from "../src/call-brain";
import { brainEnv } from "./call-brain-worker";
import { fakeScheduler } from "./fake-scheduler";
import { request } from "./group-request";
import { context, day, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

const started = z.looseObject({
  callId: z.uuid(), variables: z.record(z.string(), z.string()), callBrainToken: z.string().optional(),
  shortCallKind: z.string().nullish(),
});
async function start(input: object, extra: object = {}) {
  const result = await request("POST", "/v1/calls", { ...day, ...input }, {
    bindings: { ...fakeScheduler().bindings, ELEVENLABS_AGENT_ID: "legacy", ...extra },
  });
  expect(result.status).toBe(201);
  return started.parse(await result.json());
}
const event = { start: instant("10:00"), end: instant("11:00"), title: "非公開の用件" };
const before = { kind: "checkin", shortCallKind: "before_event", supportsCallBrain: true, events: [event] };

it.each(["evening", "checkin", "nudge"])("配信済み端末の %s は既定の最初の一言と応答の項目を変えない", async kind => {
  const { profile, db } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  profile.ai_consent_version = AI_CONSENT_VERSION;
  profile.ai_consent_at = day.now;
  const { bindings, objects } = await brainEnv();
  const response = await start({ kind, supportsTaskQuestions: true }, { ...bindings, ELEVENLABS_SUMMARY_AGENT_ID: "summary" });
  expect(response.variables.opening_line).toBe("今日の9時5分から10時は空けとく？");
  expect(response.variables).not.toHaveProperty("verified_plan_summary");
  expect(response.variables).not.toHaveProperty("short_call_kind");
  expect(Object.keys(response).sort()).toEqual(["callId", "conversationToken", "decision", "slotContext", "variables"]);
  expect(objects.size).toBe(0);
  expect(db.mock.calls.find(([url]) => url.hostname === "api.elevenlabs.io")?.[0].searchParams.get("agent_id")).toBe("legacy");
});

it("設定を足さない新端末でも、予定前・着手・締切の主題を最初の一言にする", async () => {
  const { task, calls } = server();
  task.due_at = instant("09:55");
  const first = await start(before);
  expect(first.shortCallKind).toBe("before_event");
  expect(first.variables.short_call_kind).toBe("before_event");
  expect(first.variables.opening_line).toMatch(/10時.*予定.*下書き/u);
  expect(first.variables.opening_line).toContain(first.variables.verified_plan_summary);
  expect(JSON.stringify(first.variables)).not.toContain(event.title);
  expect(first).not.toHaveProperty("callBrainToken");
  expect(first).not.toHaveProperty("callProjection");
  const action = await start({ kind: "nudge", supportsCallBrain: true });
  expect(action.shortCallKind).toBe("action");
  expect(action.variables.opening_line).toMatch(/下書き.*始め/u);
  task.due_at = instant("09:05");
  const risk = await start({ kind: "checkin", supportsCallBrain: true, shortCallKind: "at_risk" });
  expect(risk.shortCallKind).toBe("at_risk");
  expect(risk.variables.opening_line).toMatch(/締切.*分足りない/u);
  for (const call of calls) expect(call).not.toHaveProperty("day_question");
});

it("夜は計画を記録し直す前に履歴を読み、済んだ分と残り、明日以降の順を伝える", async () => {
  const { task, db } = server();
  task.due_at = "2026-12-08T20:00:00+09:00";
  const fallback = db.getMockImplementation();
  assert(fallback);
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_placements") && url.searchParams.get("select")?.includes("done_at")) {
      return Response.json([{ task_id: task.id, step_id: crypto.randomUUID(), outcome: "done", done_at: instant("11:00"), step: { title: "構成" } }]);
    }
    return fallback(url, init);
  });
  const call = await start({ kind: "evening", now: instant("23:50"), supportsCallBrain: true,
    future: { through: "2026-12-09", calendarChecked: true, busy: [] } });
  expect(call.shortCallKind).toBeNull();
  expect(call.variables.short_call_kind).toBe("");
  expect(call.variables.verified_plan_summary).toMatch(/今日.*構成.*1件.*完了.*1件.*残り.*1件.*明日以降.*下書き/u);
  expect(call.variables.opening_line).toContain(call.variables.verified_plan_summary);
  expect(call).not.toHaveProperty("callBrainToken");
  const order = db.mock.calls.map(([url]) => url.pathname);
  const read = order.findIndex(path => path.endsWith("/fm_placements"));
  const write = order.findIndex(path => path.includes("/rpc/fm_record_placements"));
  expect(read).toBeGreaterThanOrEqual(0);
  if (write >= 0) expect(read).toBeLessThan(write);
});

it("要約版・通常版・短い版のエージェントを選び、印と計算の入力は動的変数に含めない", async () => {
  const { profile, db, calls } = server();
  const { bindings, objects } = await brainEnv();
  bindings.ELEVENLABS_SUMMARY_AGENT_ID = "summary";
  const summary = await start(before, bindings);
  expect(summary).not.toHaveProperty("callBrainToken");
  expect(summary.variables.short_call_kind).toBe("before_event");
  profile.ai_consent_version = AI_CONSENT_VERSION;
  profile.ai_consent_at = day.now;
  const regular = await start({ kind: "manual", supportsCallBrain: true }, bindings);
  const short = await start(before, bindings);
  const agents = db.mock.calls.filter(([url]) => url.hostname === "api.elevenlabs.io").map(([url]) => url.searchParams.get("agent_id"));
  expect(agents).toEqual(["summary", "custom", "brief"]);
  for (const result of [regular, short]) {
    const token = result.callBrainToken;
    assert(token);
    expect(token).toHaveLength(64);
    expect(Object.keys(result.variables).sort()).toEqual(["opening_line", "short_call_kind", "verified_plan_summary"]);
    expect(JSON.stringify(result.variables)).not.toContain(token);
    expect(JSON.stringify(calls)).not.toContain(token);
    const stored = objects.get(token)?.data.get("session") as StoredCall | undefined;
    expect(stored?.callId).toBe(result.callId);
    expect(stored?.userId).toBe(profile.user_id);
    expect(stored?.context.plan?.verified).toBe(true);
    expect(JSON.stringify(stored)).not.toMatch(/"engine"|"capacity"|"cognitive"|"uncertainty"|"basis"/u);
    expect(JSON.stringify(stored)).not.toContain(event.title);
    expect(result).not.toHaveProperty("callProjection");
  }
  expect(objects.size).toBe(2);
});
