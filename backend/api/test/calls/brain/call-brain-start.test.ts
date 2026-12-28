import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../../../src/ai/ai-consent";
import type { StoredCall } from "../../../src/calls/brain/call-brain";
import { preparedContext } from "../../../src/calls/brain/call-brain-session";
import { brainEnv, character, human, readAnswer, requestBrain } from "./call-brain-worker";
import { fakeScheduler } from "../scheduling/fake-scheduler";
import { fakeNode } from "../../tasks/fake-task-tree";
import { request } from "../../groups/group-request";
import { context, day, server } from "../../planning/question-api";
import { instant } from "../../planning/student-day";
import { taskRow } from "../../tasks/task-tree-api";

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
const action = { kind: "nudge", shortCallKind: "action", supportsCallBrain: true };
const risk = { kind: "checkin", shortCallKind: "at_risk", supportsCallBrain: true };

const future = { through: "2026-12-09", calendarChecked: true, busy: [] };
it.each([false, true])("行動の電話に出たことを着信の管理に一度伝える（supportsCallBrain=%s）", async supportsCallBrain => {
  const { node } = server();
  const scheduler = fakeScheduler();
  const answered = vi.spyOn(scheduler.CALL_SCHEDULER.get(), "answered");
  await start({ ...action, supportsCallBrain, actionId: node.id }, scheduler.bindings);
  expect(answered).toHaveBeenCalledExactlyOnceWith("nudge", { actionId: node.id });
});

for (const custom of [false, true]) {
  it.each([
    { now: "09:10", available: 40, minutes: 50, due: instant("09:50"), risk: true },
    { now: "09:00", available: 15, minutes: 60, due: instant("09:15"), risk: true },
    { now: "09:00", minutes: 20, due: "2026-12-08T10:00:00+09:00", risk: false, busy: true, slot: "7時45分" },
    { now: "21:30", minutes: 90, due: "2026-12-08T12:00:00+09:00", risk: false, slot: "8時35分" },
  ])(`今日の枠から外れた $minutes 分の行動を締切と次の枠で案内する（custom=${String(custom)}）`, async row => {
    const { task, node, profile } = server();
    task.due_at = row.due;
    node.minutes = row.minutes;
    profile.ai_consent_version = AI_CONSENT_VERSION;
    profile.ai_consent_at = day.now;
    const { bindings, objects } = await brainEnv();
    const events = row.busy ? [{ start: instant("09:00"), end: instant("23:59") }] : [];
    const result = await start({ ...action, actionId: node.id, now: instant(row.now), events, future }, custom ? bindings : {});
    const { variables, callBrainToken } = result;
    expect(!!callBrainToken).toBe(custom);
    expect(variables.opening_line).not.toContain("確認せんでええ");
    expect(variables.opening_line).toMatch(/^[^？?]+？$/u);
    if (row.risk) {
      expect(variables.opening_line).toContain(`締切まであと${String(row.available)}分で、作業は${String(row.minutes)}分かかる見込みやよ。`);
      expect(variables.opening_line).not.toContain("分足りない");
      expect(variables.verified_plan_summary).toContain("できれば");
      expect(variables.opening_line).toContain("範囲を絞るか、期限を相談するか、どっちがええ？");
      expect(result.shortCallKind).toBe("at_risk");
      if (callBrainToken) {
        const state = await objects.get(callBrainToken)?.brain.begin([]);
        expect(state?.call.plan?.focus).toBe(task.id);
        expect(state?.call.plan?.candidates.map(c => c.taskId)).toEqual([task.id]);
      } else {
        expect(variables.call_goal).toContain("締切");
        expect(variables.deadline_risk).toBe(variables.verified_plan_summary);
      }
    } else {
      expect(variables.opening_line).toContain(`「下書き」、明日${row.slot ?? ""}から${String(row.minutes)}分`);
      expect(variables.opening_line).not.toContain("置き直した");
      if (callBrainToken) expect((await objects.get(callBrainToken)?.brain.begin([]))?.call.plan).toBeUndefined();
      else expect(variables.call_goal).toContain("新しく促さない");
    }
  });
}

it("締切を過ぎた行動を解消済みにしない", async () => {
  const { node, task } = server();
  task.due_at = instant("08:55");
  const { variables } = await start({ ...action, actionId: node.id, future });
  expect(variables.opening_line).toContain("締切を過ぎとるよ");
  expect(variables.deadline_risk).toEqual(variables.verified_plan_summary);
});

function pair() {
  const state = server();
  state.task.due_at = instant("10:00");
  const other = taskRow({ title: "発表", load: "light", due_at: instant("15:00") });
  const second = fakeNode(other, "図を選ぶ", { minutes: 20, minutes_source: "stated", splittable: false });
  state.tasks.push(other);
  return { ...state, other, second };
}

it("合図の行動が今の先頭と違っても、その行動だけを話す。ID と他の作業は音声変数へ渡さない", async () => {
  const { second, node } = pair();
  const untargeted = await start(action);
  expect(untargeted.variables.opening_line).toContain("下書き");
  const targeted = await start({ ...action, actionId: second.id.toUpperCase() });
  expect(targeted.variables.opening_line).toContain("図を選ぶ");
  expect(Object.keys(targeted.variables).sort()).toEqual(Object.keys(untargeted.variables).sort());
  const payload = JSON.stringify(targeted.variables);
  for (const omitted of ["下書き", "原稿", node.id, second.id]) expect(payload).not.toContain(omitted);
});

it("複数の不足があるときは合図の締切だけを説明し、該当する不足がなければ中立にする", async () => {
  const { task, other } = pair();
  task.due_at = instant("09:03");
  other.due_at = instant("09:05");
  const focused = await start({ ...risk, taskId: other.id });
  expect(focused.variables.opening_line).toMatch(/図を選ぶ.*締切まであと5分.*作業は20分/u);
  expect(JSON.stringify(focused.variables)).not.toMatch(/下書き|原稿/u);
  other.due_at = instant("15:00");
  const cleared = await start({ ...risk, taskId: other.id });
  const unknown = await start({ ...risk, taskId: crypto.randomUUID() });
  expect(cleared.variables).toEqual(unknown.variables);
  expect(cleared.variables.opening_line).not.toContain("確認せんでええ");
  expect(cleared.variables.opening_line).not.toMatch(/図を選ぶ|下書き|足りない/u);
});

it("着手済み・完了済み・見送りだけを解消済みにし、知らない行動は中立にする", async () => {
  const { node, db, second } = pair();
  const unknown = await start({ ...action, actionId: crypto.randomUUID() });
  const handle = db.getMockImplementation();
  assert(handle);
  const rows = [{ node_id: node.id, step_id: null }];
  db.mockImplementation((url, init) => url.pathname.endsWith("/fm_focus_sessions") ? Response.json(rows) : handle(url, init));
  const begun = await start({ ...action, actionId: node.id });
  expect(unknown.variables.opening_line).not.toContain("確認せんでええ");
  expect(unknown.variables.call_goal).not.toContain("解消済み");
  expect(begun.variables.opening_line).toContain("確認せんでええ");
  const pending = await start({ ...action, actionId: second.id });
  expect(pending.variables.opening_line).toContain("図を選ぶ");
  rows.length = 0;
  const removed = await start({ ...action, actionId: node.id, declined: [{ actionId: node.id, until: instant("23:59") }] });
  expect(removed.variables).toEqual(begun.variables);
  node.done_at = instant("08:50");
  const done = await start({ ...action, actionId: node.id });
  expect(done.variables).toEqual(begun.variables);
  expect(done.variables.opening_line).toContain("確認せんでええ");
  expect(JSON.stringify(done.variables)).not.toMatch(/下書き|図を選ぶ|原稿|発表/u);
});

it("Custom でも合図の対象に絞り、解消後は新しい提案をせず、本人が話したいときだけ聞く", async () => {
  const { profile, second, other } = pair();
  profile.ai_consent_version = AI_CONSENT_VERSION;
  profile.ai_consent_at = day.now;
  const { bindings, objects } = await brainEnv();
  const current = await start({ ...action, actionId: second.id }, bindings);
  assert(current.callBrainToken);
  const stored = objects.get(current.callBrainToken)?.data.get("session") as StoredCall | undefined;
  expect(stored?.context.plan?.focus).toBe(other.id);
  expect(stored?.context.plan?.candidates.map(c => c.taskId)).toEqual([other.id]);
  const closed = await start({ ...action, actionId: crypto.randomUUID() }, bindings);
  const { callBrainToken, variables } = closed;
  assert(callBrainToken && variables.opening_line);
  const opening = character(variables.opening_line);
  const listen = await readAnswer(await requestBrain(bindings, [opening, human("少し話したい")], callBrainToken));
  expect(listen.tools).toHaveLength(0);
  expect(listen.text).toContain("聞いとる");
  const goodbye = await readAnswer(await requestBrain(bindings, [opening, human("特にない")], callBrainToken));
  expect(goodbye.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(goodbye.text).not.toMatch(/下書き|図を選ぶ|始め/u);
  const state = objects.get(callBrainToken);
  expect(state?.records().every(r => !r.proposal && !r.metrics.tools.length)).toBe(true);
});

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
  expect(objects.size).toBe(1);
  expect(response.variables.secret__call_id).toBe(response.callId);
  expect(response).not.toHaveProperty("callBrainToken");
  expect(db.mock.calls.find(([url]) => url.hostname === "api.elevenlabs.io")?.[0].searchParams.get("agent_id")).toBe("legacy");
});

it("設定を足さない新端末でも、予定前・着手・締切の主題を最初の一言にする", async () => {
  const { task, calls } = server();
  task.due_at = instant("09:55");
  const first = await start(before);
  expect(first.shortCallKind).toBe("before_event");
  expect(first.variables.short_call_kind).toBe("before_event");
  expect(first.variables.opening_line).toMatch(/10時.*予定.*下書き/u);
  expect(first.variables.opening_line).toMatch(/今から20分.*？$/u);
  expect(first.variables.verified_plan_summary).toMatch(/10時.*下書き/u);
  expect(JSON.stringify(first.variables)).not.toContain(event.title);
  expect(first).not.toHaveProperty("callBrainToken");
  expect(first).not.toHaveProperty("callProjection");
  const action = await start({ kind: "nudge", supportsCallBrain: true });
  expect(action.shortCallKind).toBe("action");
  expect(action.variables.opening_line).toBe("「下書き」、手つけられそう？");
  task.due_at = instant("09:05");
  const risk = await start({ kind: "checkin", supportsCallBrain: true, shortCallKind: "at_risk" });
  expect(risk.shortCallKind).toBe("at_risk");
  expect(risk.variables.opening_line).toMatch(/締切まであと5分.*作業は20分/u);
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
  expect(call.variables.opening_line).toMatch(/今日の予定1件.*完了の記録は1件.*？$/u);
  expect(call.variables.opening_line).not.toContain("明日以降");
  expect(call).not.toHaveProperty("callBrainToken");
  const order = db.mock.calls.map(([url]) => url.pathname);
  const read = order.findIndex(path => path.endsWith("/fm_placements"));
  const write = order.findIndex(path => path.includes("/rpc/fm_record_placements"));
  expect(read).toBeGreaterThanOrEqual(0);
  if (write >= 0) expect(read).toBeLessThan(write);
});

it.each(["ai-v2", "ai-v3"])("%s の版を保って要約版・通常版・短い版を選び、印と計算の入力は動的変数に含めない", async version => {
  const { profile, db, calls } = server();
  const { bindings, objects } = await brainEnv();
  bindings.ELEVENLABS_SUMMARY_AGENT_ID = "summary";
  const summary = await start(before, bindings);
  expect(summary).not.toHaveProperty("callBrainToken");
  expect(summary.variables.short_call_kind).toBe("before_event");
  profile.ai_consent_version = version;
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
    assert(stored);
    expect(stored.callId).toBe(result.callId);
    expect(stored.userId).toBe(profile.user_id);
    expect(stored.context.consentVersion).toBe(version);
    expect(preparedContext(stored.context)).not.toContain(version);
    expect(JSON.stringify(result.variables)).not.toContain(version);
    expect(stored.context.plan?.verified).toBe(true);
    expect(JSON.stringify(stored)).not.toMatch(/"engine"|"capacity"|"cognitive"|"uncertainty"|"basis"/u);
    expect(JSON.stringify(stored)).not.toContain(event.title);
    expect(result).not.toHaveProperty("callProjection");
  }
  expect(objects.size).toBe(3);
  expect(summary.variables.secret__call_id).toBe(summary.callId);
});
