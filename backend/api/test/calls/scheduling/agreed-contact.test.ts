import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placeNudges, type LadderPlan } from "../../../src/calls/scheduling/call-rules";
import { request, fakeDb, userId } from "../../groups/group-request";
import { day, server } from "../../planning/question-api";
import { fakeNode } from "../../tasks/fake-task-tree";
import { taskRow } from "../../tasks/task-tree-api";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const at = (minutes: number) => start + minutes * minute;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();
const date = "2026-12-08";
const block = { actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: at(30), agreed: true };
const plan: LadderPlan = { date, blocks: [block], outlooks: [] };
const settings = rules({ morningMinutes: null, ladder: { plan } });

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("合意を取り消していない開始の声かけ", () => {
  it.each([-60_001, -60_000, -1, 0, 1, 60_000, 60_001])("締切がなくてもDBとのずれが1分以内なら予約する。差は %i ms", drift => {
    const calls = placeNudges(settings, [block.start + drift], [], start);
    expect(calls.map(row => row.at)).toEqual(Math.abs(drift) <= minute ? [at(45)] : []);
  });

  it.each([[true, true], [false, true], [true, false], [false, false]])(
    "締切が昨日でも開始直後でも合意した開始を一度だけ確認する。電話 %s、端末の詳細計画 %s", async (ringForCalls, ladder) => {
      for (const dueAt of [start - DAY, at(33), at(45)]) {
        vi.setSystemTime(start);
        const { object } = scheduler(await env("AGREEDDUE"));
        const agreedPlan: LadderPlan = { ...plan, outlooks: [
          { taskId: block.taskId, todayMinutes: 25, dueAt, outlook: dueAt < start ? "overdue" : "tight" },
        ] };
        await object.setDevice(token, "production");
        await object.setDevice(token, "production", "push");
        const source = ladder ? { ladder: { plan: agreedPlan } } : { agreedPlan };
        await object.setRules({ ...rules({ morningMinutes: null }), ringForCalls, ...source });
        await object.setAgreed([block.start]);
        expect(await object.scheduled()).toEqual([{ at: iso(45), kind: "nudge" }]);
        const sends = apns(200);
        vi.setSystemTime(at(45));
        await object.alarm();
        await object.alarm();
        expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type")))
          .toEqual([ringForCalls ? "voip" : "alert"]);
      }
    });

  it.each([true, false])("電話 %s でも、3時57分の合意の声かけを翌計画日の4時12分に持ち越さない", async ringForCalls => {
    vi.setSystemTime(Date.parse("2026-12-09T03:42:00+09:00"));
    const task = taskRow({ id: block.taskId, planned_at: "2026-12-09T03:57:00+09:00" });
    fakeNode(task, "確認", { id: block.actionId });
    const profile = { onboarded_at: iso(-1), ring_for_calls: ringForCalls, wake_minutes: 420, evening_call_minutes: null };
    fakeDb(new Map<string, unknown>([["fm_profiles", [profile]], ["fm_tasks", [task]]]));
    const { object } = scheduler({ ...await env("DAYEND"), TIME_ZONE: "Asia/Tokyo" });
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    const response = await request("PUT", "/v1/calls/schedule", rules({ morningMinutes: null }), { bindings });
    expect(await response.json()).toEqual({ calls: [] });
    const sends = apns(200);
    vi.setSystemTime(Date.parse("2026-12-09T04:12:00+09:00"));
    await object.alarm();
    expect(sends).not.toHaveBeenCalled();
  });

  it.each([["proactive", 15], ["normal", 15], ["gentle", 20]] as const)(
    "余裕や見通しの有無によらず %s で %i 分後。集中済みと合意の取り消しでは出さない", (intensity, delay) => {
      for (const outlook of ["ok", "tight", "unknown"] as const) {
        const outlooks = [{ taskId: block.taskId, todayMinutes: 25, dueAt: start + DAY, outlook }];
        const current = { ...settings, ladder: { intensity, plan: { ...plan, outlooks } } };
        expect(placeNudges(current, [block.start], [], start).map(call => call.at)).toEqual([at(30 + delay)]);
        expect(placeNudges(current, [block.start], [block.start], start)).toEqual([]);
        expect(placeNudges(current, [], [], start)).toEqual([]);
      }
    });

  it.each([
    ["normal", false, 12, 15], ["normal", true, 12, 15], ["proactive", false, 15, 15], ["gentle", true, 19, 20],
  ] as const)("%s、静かな日 %s で10分後の未開始を%i分後の集中で更新し、電話も通知も出さない", async (intensity, quiet, elapsed, delay) => {
    const { object, alarmAt, values } = scheduler(await env("AGREEDSTART"));
    const sends = apns(200);
    const schedule = { ...settings, ladder: { plan, intensity, quietDate: quiet ? date : undefined } };
    const startedAt = at(30 + elapsed);
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    await object.setRules(schedule);
    await object.setAgreed([block.start]);
    expect(alarmAt()).toBe(at(40));
    vi.setSystemTime(at(40));
    await object.alarm();
    expect(values.get("starts")).toMatchObject([{ actionId: block.actionId, started: false }]);
    expect(alarmAt()).toBe(at(30 + delay));
    vi.setSystemTime(startedAt);
    await object.focusStarted(startedAt, block.actionId, 25);
    expect(values.get("starts")).toMatchObject([{ actionId: block.actionId, started: true, startedAt }]);
    expect(await object.scheduled()).toEqual([]);
    await object.setRules(schedule);
    expect(values.get("starts")).toMatchObject([{ actionId: block.actionId, started: true, startedAt }]);
    expect(await object.scheduled()).toEqual([]);
    vi.setSystemTime(at(30 + delay));
    await object.alarm();
    expect(sends).not.toHaveBeenCalled();
  });

  it.each([[true, true], [false, true], [true, false], [false, false]])(
    "問いなし、電話 %s、端末の詳細計画 %s で8:45に一度だけ届け、行動を始めていたら届けない", async (ringForCalls, ladder) => {
      for (const focused of [false, true]) {
        vi.setSystemTime(start);
        const task = taskRow({ id: block.taskId, planned_at: iso(30) });
        fakeNode(task, "確認", { id: block.actionId });
        const profile = { onboarded_at: iso(-1), ring_for_calls: ringForCalls, wake_minutes: 420, evening_call_minutes: null };
        fakeDb(new Map<string, unknown>([["fm_profiles", [profile]], ["fm_tasks", [task]]]));
        const { object } = scheduler({ ...await env("AGREED"), TIME_ZONE: "Asia/Tokyo" });
        const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
        await object.setDevice(token, "production");
        await object.setDevice(token, "production", "push");
        const body = { ...settings, ladder: ladder ? { plan: {
          ...plan, blocks: [{ ...block, taskId: block.taskId.toUpperCase(), actionId: block.actionId.toUpperCase() }],
        } } : undefined };
        const response = await request("PUT", "/v1/calls/schedule", body, { bindings });
        expect(await response.json()).toEqual({ calls: [{ at: iso(45), kind: "nudge" }] });
        if (focused) {
          vi.setSystemTime(block.start);
          await object.focusStarted(block.start, block.actionId, 25);
          expect(await object.scheduled()).toEqual([]);
        }
        const sends = apns(200);
        vi.setSystemTime(at(45));
        await object.alarm();
        await object.alarm();
        expect(sends).toHaveBeenCalledTimes(focused ? 0 : 1);
        if (focused) continue;
        const init = sends.mock.calls[0]?.[1];
        expect(new Headers(init?.headers).get("apns-push-type")).toBe(ringForCalls ? "voip" : "alert");
        if (typeof init?.body !== "string") throw new Error("missing_body");
        if (ringForCalls) expect(JSON.parse(init.body)).toMatchObject({ kind: "nudge" });
        else expect(JSON.parse(init.body)).toEqual({
          aps: { alert: { title: "始める時刻です", body: "今から始められそう？" }, sound: "default" },
          callKind: "nudge", taskId: block.taskId, actionId: block.actionId,
        });
      }
    });
});

it.each([[true, true], [true, false], [false, true], [false, false]])(
  "電話 %s、詳細計画 %s で本人が相談した開始だけを再同期後も止め、時刻を変えたら改めて確認する", async (ringForCalls, ladder) => {
    const { object } = scheduler(await env("CONSULT"));
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    const sync = async (time: number) => {
      const agreedPlan = { ...plan, blocks: [{ ...block, start: time }] };
      const source = ladder ? { ladder: { plan: agreedPlan } } : { agreedPlan };
      await object.setRules({ ...rules({ morningMinutes: null }), ringForCalls, ...source });
      await object.setAgreed([time]);
    };
    await sync(block.start);
    vi.setSystemTime(block.start);
    await object.answered("nudge");
    await object.answered("nudge", { actionId: crypto.randomUUID() });
    expect(await object.scheduled()).toEqual([{ at: iso(45), kind: "nudge" }]);
    await object.answered("nudge", { actionId: block.actionId });
    expect(await object.scheduled()).toEqual([]);
    await sync(block.start);
    expect(await object.scheduled()).toEqual([]);
    const sends = apns(200);
    vi.setSystemTime(at(45));
    await object.alarm();
    expect(sends).not.toHaveBeenCalled();
    await sync(at(45));
    expect(await object.scheduled()).toEqual([{ at: iso(60), kind: "nudge" }]);
    vi.setSystemTime(at(60));
    await object.alarm();
    expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type")))
      .toEqual([ringForCalls ? "voip" : "alert"]);
  });

it("同じ時刻の別の行動の声かけは、相談しても消さない", async () => {
  const { object } = scheduler(await env("CONSULTOTHER"));
  const other = { ...block, actionId: crypto.randomUUID(), taskId: crypto.randomUUID() };
  await object.setDevice(token, "production", "push");
  await object.setRules({ ...settings, ringForCalls: false, ladder: { plan: { ...plan, blocks: [block, other] } } });
  await object.setAgreed([block.start]);
  vi.setSystemTime(at(44));
  await object.answered("nudge", { actionId: block.actionId });
  const sends = apns(200);
  vi.setSystemTime(at(45));
  await object.alarm();
  expect(sends).toHaveBeenCalledOnce();
  expect(sends.mock.calls[0]?.[1].body).toContain(other.actionId);
  expect(await object.scheduled()).toEqual([]);
});

it("別の行動の相談で直前の着信に応答したことにしない", async () => {
  const { object, values } = scheduler(await env("CONSULTRESPONSE"));
  await object.setDevice(token, "production");
  await object.setRules(settings);
  await object.setAgreed([block.start]);
  apns(200);
  vi.setSystemTime(at(45));
  await object.alarm();
  await object.answered("nudge", { actionId: crypto.randomUUID() });
  expect(values.get("contacts")).not.toMatchObject([{ response: "answered" }]);
  await object.answered("nudge", { actionId: block.actionId });
  expect(values.get("contacts")).toMatchObject([{ response: "answered" }]);
});

it("本人が通話で相談を始めたら、その行動の開始の声かけだけを止める", async () => {
  const { task, node } = server();
  task.due_at = iso(780);
  const consulted = { ...block, taskId: task.id, actionId: node.id };
  const other = { ...block, actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: at(90) };
  const { object } = scheduler(await env("CONSULTROUTE"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object }, ELEVENLABS_AGENT_ID: "legacy" };
  await object.setDevice(token, "production", "push");
  await object.setRules({ ...settings, ringForCalls: false, ladder: { plan: { ...plan, blocks: [consulted, other] } } });
  await object.setAgreed([consulted.start, other.start]);
  expect(await object.scheduled()).toEqual([{ at: iso(45), kind: "nudge" }, { at: iso(105), kind: "nudge" }]);
  vi.setSystemTime(at(25));
  const input = { ...day, now: iso(25), dayStart: iso(-30), kind: "nudge", actionId: node.id, taskId: task.id };
  expect((await request("POST", "/v1/calls", input, { bindings })).status).toBe(201);
  expect(await object.scheduled()).toEqual([{ at: iso(105), kind: "nudge" }]);
});

it.each(["始める", "今はしない"])("電話が切でも開始の通知で「%s」を選んだら、再同期しても声をかけない", async choice => {
  const task = taskRow({ id: block.taskId, planned_at: iso(30) });
  fakeNode(task, "確認", { id: block.actionId });
  const session = { id: crypto.randomUUID() };
  fakeDb(new Map<string, unknown>([
    ["fm_profiles", [{ onboarded_at: iso(-1), ring_for_calls: false, wake_minutes: 420, evening_call_minutes: null }]],
    ["fm_tasks", [task]], ["rpc/fm_upsert_focus_session", [session]], ["fm_group_task_links", []],
  ]));
  const { object } = scheduler({ ...await env("CHOICE"), TIME_ZONE: "Asia/Tokyo" });
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  await object.setDevice(token, "production", "push");
  const sync = () => request("PUT", "/v1/calls/schedule", { ...settings, ladder: undefined }, { bindings });
  expect(await (await sync()).json()).toEqual({ calls: [{ at: iso(45), kind: "nudge" }] });
  vi.setSystemTime(block.start);
  const actionId = block.actionId.toUpperCase();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (choice === "始める") {
      const result = await request("POST", "/v1/focus-sessions", {
        taskId: task.id, nodeId: actionId, startedAt: iso(30), plannedMinutes: 25,
      }, { bindings });
      expect(result.status).toBe(201);
      expect(await result.json()).toEqual(session);
    } else {
      const result = await request("POST", "/v1/calls/not-started", { actionId }, { bindings });
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ next: "keep" });
    }
    expect(await object.scheduled()).toEqual([]);
  }
  expect(await (await sync()).json()).toEqual({ calls: [] });
  const sends = apns(200);
  vi.setSystemTime(at(45));
  await object.alarm();
  expect(sends).not.toHaveBeenCalled();
});

it.each([[false, 10], [true, 10], [false, 33], [true, 33]] as const)(
  "今日はここまで・休憩の見送りで、同じ日の対象だけを止める。電話 %s、見送りは8時から %i 分後", async (ringForCalls, elapsed) => {
    const paused = taskRow({ id: block.taskId, planned_at: iso(30) });
    fakeNode(paused, "確認", { id: block.actionId });
    const later = taskRow({ planned_at: iso(120) });
    fakeNode(later, "印刷");
    const profile = { onboarded_at: iso(-1), ring_for_calls: ringForCalls, wake_minutes: 420, evening_call_minutes: null };
    fakeDb(new Map<string, unknown>([["fm_profiles", [profile]], ["fm_tasks", [paused, later]]]));
    const { object } = scheduler({ ...await env("PAUSE"), TIME_ZONE: "Asia/Tokyo" });
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    const sync = async () => (await request("PUT", "/v1/calls/schedule", { ...settings, ladder: undefined }, { bindings })).json();
    const nudge = (offset: number) => ({ at: iso(offset), kind: "nudge" });
    expect(await sync()).toEqual({ calls: [nudge(45), nudge(135)] });
    vi.setSystemTime(at(elapsed));
    const decline = await request("POST", "/v1/calls/not-started", { actionId: block.actionId }, { bindings });
    expect(await decline.json()).toEqual({ next: "keep" });
    expect(await object.scheduled()).toEqual([nudge(135)]);
    expect(await sync()).toEqual({ calls: [nudge(135)] });
    const dbFetch = fetch;
    const sends = apns(200);
    vi.setSystemTime(at(45));
    await object.alarm();
    expect(sends).not.toHaveBeenCalled();
    vi.setSystemTime(at(135));
    await object.alarm();
    expect(sends).toHaveBeenCalledOnce();
    expect(new Headers(sends.mock.calls[0]?.[1].headers).get("apns-push-type")).toBe(ringForCalls ? "voip" : "alert");
    vi.stubGlobal("fetch", dbFetch);
    vi.setSystemTime(start + DAY);
    paused.planned_at = iso(1440 + 30);
    expect(await sync()).toEqual({ calls: [nudge(1440 + 45)] });
  });

describe("端末の詳細計画がなく、合意した開始と朝夜が重なるとき", () => {
  async function overlap(kind: "morning" | "evening", offset: number, ringForCalls: boolean, {
    second = false, busy = [],
  }: { second?: boolean; busy?: { start: string; end: string }[] } = {}) {
    const { object } = scheduler(await env("DEFERANCHOR"));
    const first = { ...block, start: at(offset - 16) };
    const blocks = [first];
    if (second) blocks.push({ ...block, actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: at(offset + 31) });
    const anchor = kind === "morning" ? { morningMinutes: 480 + offset } : { morningMinutes: null, eveningMinutes: 480 + offset };
    const input = { ...rules({ ...anchor, busy }), ringForCalls, agreedPlan: { ...plan, blocks } };
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    await object.setRules(input);
    await object.setTaskContact(true, start);
    await object.setAgreed(blocks.map(row => row.start));
    const sends = apns(200);
    const wake = async (elapsed: number) => {
      vi.setSystemTime(at(offset + elapsed));
      await object.alarm();
    };
    await wake(0);
    expect(sends).toHaveBeenCalledOnce();
    expect(sends.mock.calls[0]?.[1].body).toContain('"nudge"');
    return { object, sends, wake, input };
  }

  it.each([["morning", 35], ["evening", 815]] as const)("電話が入なら先に声をかけ、%s は45分後に通知する", async (kind, offset) => {
    const { object, sends, wake, input } = await overlap(kind, offset, true);
    const later = [{ at: iso(offset + 45), kind }];
    expect(await object.scheduled()).toEqual(later);
    await object.setRules(input);
    expect(await object.scheduled()).toEqual(later);
    await wake(45);
    await wake(45);
    expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"))).toEqual(["voip", "alert"]);
    expect(sends.mock.calls[1]?.[1].body).toContain(`"callKind":"${kind}"`);
    expect(await object.scheduled()).toEqual([]);
  });

  it.each([["morning", 35], ["evening", 815]] as const)("電話が切で %s の繰り延べが1分遅れて別の開始と重なっても残す", async (kind, offset) => {
    const { object, sends, wake } = await overlap(kind, offset, false, { second: true });
    expect(await object.scheduled()).toEqual([{ at: iso(offset + 45), kind }, { at: iso(offset + 46), kind: "nudge" }]);
    await wake(46);
    expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"nudge"');
    expect(await object.scheduled()).toEqual([{ at: iso(offset + 91), kind }]);
    await wake(91);
    await wake(91);
    expect(sends).toHaveBeenCalledTimes(3);
    expect(sends.mock.calls[2]?.[1].body).toContain(`"callKind":"${kind}"`);
    expect(await object.scheduled()).toEqual([]);
  });

  it.each([953, 955])("予定が8時から %i 分後に終わるとき、夜の通知が就寝に収まれば繰り延べる", async end => {
    const { object, sends, wake } = await overlap("evening", 875, false, { busy: [{ start: iso(920), end: iso(end) }] });
    expect(await object.scheduled()).toEqual(end === 953 ? [{ kind: "evening", at: iso(958) }] : []);
    await wake(end + 5 - 875);
    expect(sends).toHaveBeenCalledTimes(end === 953 ? 2 : 1);
    if (end === 953) expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"evening"');
  });

  it.each([true, false])("繰り延べた朝に予定が入ったら、電話 %s でも終わった後の通知にする", async ring => {
    const { object, sends, wake, input } = await overlap("morning", 35, ring);
    await object.setRules({ ...input, busy: [{ start: at(75), end: at(90) }] });
    await wake(45);
    expect(sends).toHaveBeenCalledOnce();
    expect(await object.scheduled()).toEqual([{ at: iso(95), kind: "morning" }]);
    await wake(60);
    expect(sends).toHaveBeenCalledTimes(2);
    expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"morning"');
  });

  it("繰り延べの間に新しい時刻で朝を通知したら、元の通知は送らない", async () => {
    const { object, sends, wake, input } = await overlap("morning", 35, false);
    await object.setRules({ ...input, morningMinutes: 540 });
    await wake(25);
    expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"morning"');
    await wake(45);
    expect(sends).toHaveBeenCalledTimes(2);
  });
});

it.each(["継続", "静かな日", "完了"])("電話を切にして開始と重なった朝は、通知だけを45分後へ回す。再同期後は %s", async state => {
  const { object } = scheduler(await env("OVERLAP"));
  const urgent = { ...plan, blocks: [{ ...block, mustToday: true }] };
  await object.setDevice(token, "production");
  await object.setDevice(token, "production", "push");
  await object.setRules(rules({ morningMinutes: 525, ladder: { plan: urgent } }));
  await object.setTaskContact(true, start);
  await object.setAgreed([block.start]);
  await object.setRingForCalls(false, start + 1);
  const sends = apns(200);
  vi.setSystemTime(at(45));
  await object.alarm();
  expect(sends).toHaveBeenCalledOnce();
  expect(sends.mock.calls[0]?.[1].body).toContain('"callKind":"nudge"');
  const deferred = [{ at: iso(90), kind: "morning" }];
  expect(await object.scheduled()).toEqual(deferred);
  vi.setSystemTime(at(50));
  await object.setRules({ ...rules({ morningMinutes: 525 }), ringForCalls: false, ringUpdatedAt: at(50), agreedPlan: plan });
  expect(await object.scheduled()).toEqual(deferred);
  if (state === "静かな日") await object.quietFromCall(crypto.randomUUID(), Date.now());
  if (state === "完了") await object.setTaskContact(false, Date.now());
  vi.setSystemTime(at(90));
  await object.alarm();
  await object.alarm();
  expect(sends).toHaveBeenCalledTimes(state === "継続" ? 2 : 1);
  if (state === "継続") expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"morning"');
  for (const [, init] of sends.mock.calls) expect(new Headers(init.headers).get("apns-push-type")).toBe("alert");
  expect(await object.scheduled()).toEqual([]);
});

it.each([["normal", 30], ["gentle", 60]] as const)("間隔または上限で電話できない %s の次の合意は通知で届ける", async (intensity, gap) => {
  const first = { ...block, start: at(0), actionId: crypto.randomUUID(), taskId: crypto.randomUUID() };
  const second = { ...block, start: at(gap) };
  const { object } = scheduler(await env("LIMIT"));
  await object.setDevice(token, "production");
  await object.setDevice(token, "production", "push");
  await object.setRules(rules({ morningMinutes: null, ladder: { intensity, plan: { ...plan, blocks: [first, second] } } }));
  await object.setAgreed([first.start, second.start]);
  const sends = apns(200);
  const delay = intensity === "gentle" ? 20 : 15;
  vi.setSystemTime(at(delay));
  await object.alarm();
  await object.answered("nudge");
  vi.setSystemTime(at(gap + delay));
  await object.alarm();
  expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"))).toEqual(["voip", "alert"]);
  expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"nudge"');
});

it.each([true, false])("電話 %s でタスクの開始時刻を変更・取り消しすると予約も更新する", async ringForCalls => {
  const task = taskRow({ id: block.taskId });
  fakeNode(task, "準備", { done_at: iso(-1) });
  fakeNode(task, "確認", { id: block.actionId });
  fakeDb().mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_profiles")) return Response.json([{
      onboarded_at: iso(-1), ring_for_calls: ringForCalls, wake_minutes: 420, evening_call_minutes: null,
    }]);
    if (!url.pathname.endsWith("/fm_tasks")) return Response.json([]);
    if (init.method === "PATCH" && typeof init.body === "string") Object.assign(task, JSON.parse(init.body));
    if (url.searchParams.has("planned_at") && !task.planned_at) return Response.json([]);
    return Response.json([task]);
  });
  const { object } = scheduler({ ...await env("MOVE"), TIME_ZONE: "Asia/Tokyo" });
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const ladder = ringForCalls ? { plan: { date, blocks: [], outlooks: [] } } : undefined;
  const response = await request("PUT", "/v1/calls/schedule", { ...settings, ladder }, { bindings });
  expect(await response.json()).toEqual({ calls: [] });
  for (const planned of [30, 60, null]) {
    vi.setSystemTime(Date.now() + 1);
    const result = await request("PATCH", "/v1/tasks/" + task.id, { plannedAt: planned && iso(planned) }, { bindings });
    expect(result.status).toBe(200);
    expect(await object.scheduled()).toEqual(planned ? [{ at: iso(planned + 15), kind: "nudge" }] : []);
  }
});

it("通話で決まった開始は今日の計画の取得だけでも予約し、本人の題名は保存しない", async () => {
  const now = Date.parse(day.now);
  vi.setSystemTime(now);
  const { task, node, profile } = server();
  task.planned_at = new Date(now + 30 * minute).toISOString();
  Object.assign(profile, { onboarded_at: day.now, ring_for_calls: false });
  const { object, values } = scheduler(await env("PLAN"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  await object.setRules({ ...rules({ morningMinutes: null }), ringForCalls: false });
  const response = await request("POST", "/v1/plan/today", day, { bindings });
  expect(response.status).toBe(200);
  expect(await object.scheduled()).toEqual([{ at: new Date(now + 45 * minute).toISOString(), kind: "nudge" }]);
  expect(JSON.stringify([...values])).not.toContain(task.title);
  expect(JSON.stringify([...values])).not.toContain(node.title);
});

it.each([true, false])("電話 %s で合意していない配置は締切に響くときだけ声をかける", async ringForCalls => {
  const { object } = scheduler(await env("DEADLINE"));
  await object.setDevice(token, "production");
  await object.setDevice(token, "production", "push");
  await object.setTaskContact(true, start);
  for (const outlook of ["ok", "unknown", "tight"] as const) {
    const outlooks = [{ taskId: block.taskId, dueAt: start + DAY, todayMinutes: 10, outlook }];
    const ladder = { plan: { date, blocks: [{ ...block, agreed: false }], outlooks } };
    await object.setRules({ ...settings, ladder, ringForCalls });
    expect(await object.scheduled()).toEqual(outlook === "tight" ? [{ at: iso(50), kind: "nudge" }] : []);
  }
  const sends = apns(200);
  vi.setSystemTime(at(50));
  await object.alarm();
  expect(sends).toHaveBeenCalledOnce();
  expect(new Headers(sends.mock.calls[0]?.[1].headers).get("apns-push-type")).toBe(ringForCalls ? "voip" : "alert");
});

it.each(["静かな日", "障害", "合意を取り消し"])("電話が切の開始通知を送る直前にも %s を確認する", async state => {
  const { object, values } = scheduler(await env("RECHECK"));
  await object.setDevice(token, "production", "push");
  await object.setRules({ ...settings, ringForCalls: false });
  await object.setAgreed([block.start]);
  expect(await object.scheduled()).toEqual([{ at: iso(45), kind: "nudge" }]);
  if (state === "静かな日") await object.quietFromCall(crypto.randomUUID(), start);
  if (state === "合意を取り消し") await object.setAgreed([]);
  const sends = apns(state === "障害" ? 503 : 200);
  vi.setSystemTime(at(45));
  await object.alarm();
  if (state === "障害") {
    expect(values.get("apnsUntil")).toBe(at(105));
    expect(await object.scheduled()).toEqual([{ at: iso(105), kind: "nudge" }]);
    const retry = apns(200);
    vi.setSystemTime(at(105));
    await object.alarm();
    expect(retry).toHaveBeenCalledOnce();
    expect(retry.mock.calls[0]?.[1].body).toContain('"callKind":"nudge"');
  } else expect(sends).not.toHaveBeenCalled();
  expect(await object.scheduled()).toEqual([]);
});
