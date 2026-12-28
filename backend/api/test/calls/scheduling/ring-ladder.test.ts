import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverCallAlert, deliverVoipPush } from "../../../src/calls/scheduling/apns";
import { placeNudges, planCalls, ringPolicy, type CallRules, type LadderPlan, type Placed } from "../../../src/calls/scheduling/call-rules";
import { decideRing, planNotice, responseCounts, type ContactRecord } from "../../../src/calls/scheduling/ring-decision";
import { fakeDb, request, userId } from "../../groups/group-request";
import { apns, DAY, env, ringAnswer, rules, scheduler, schedulerWithQuestion, start, token } from "./ring-support";

const minute = 60_000;
const at = (offset: number) => start + offset * minute;
const date = "2026-12-08";
const actionId = crypto.randomUUID();
const taskId = crypto.randomUUID();
const block = { taskId, actionId, start: at(30) };
const outlook = { taskId, dueAt: start + DAY, todayMinutes: 25, outlook: "tight" } as const;
const plan: LadderPlan = { date, blocks: [block], outlooks: [outlook] };
const schedule: CallRules = {
  timeZone: "Asia/Tokyo", morningMinutes: null, eveningMinutes: null, bedtimeMinutes: 1440, busy: [], checkinAfter: [],
  ladder: { plan },
};
const deviceId = crypto.randomUUID();
const iso = (offset: number) => new Date(at(offset)).toISOString();
const event = { start: iso(90), end: iso(120) };
const active = { morningMinutes: null, ladder: { beforeEventDeviceId: deviceId, plan } };

async function setup(overrides: Parameters<typeof rules>[0] = {}, registered: string | undefined = deviceId) {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const state = scheduler({ ...await env("LADDER"), TYPESAFE_API_KEY: "fixture" });
  const { object } = state;
  await object.setDevice(token, "production", "voip", registered);
  await object.setDevice("cd".repeat(32), "production", "push");
  await object.setRules(rules({ ...active, ...overrides }));
  const apple = apns(200);
  const wake = async (offset: number) => {
    vi.setSystemTime(at(offset));
    await object.alarm();
  };
  const types = () => apple.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"));
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const post = (path: string, body: object) => request("POST", "/v1/calls/" + path, body, { bindings });
  const startFocus = async (offset: number, fields: object) => {
    vi.setSystemTime(at(offset));
    fakeDb(new Map<string, unknown>([["rpc/fm_upsert_focus_session", [{ id: crypto.randomUUID() }]], ["fm_group_task_links", []]]));
    const input = { taskId, startedAt: iso(offset), ...fields };
    expect((await request("POST", "/v1/focus-sessions", input, { bindings })).status).toBe(201);
  };
  return { ...state, apple, types, wake, post, bindings, startFocus };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function scheduleDb(enabled = true) {
  const profile = {
    onboarded_at: iso(-1), ring_for_calls: enabled, wake_minutes: 450, evening_call_minutes: null, morning_call_auto: false,
  };
  return fakeDb(new Map<string, unknown>([["fm_profiles", [profile]], ["fm_tasks", []]]));
}

describe("端末からの同期", () => {
  it.each([true, false])("予定前の種類は申告した端末にだけ送る。登録時に端末 ID あり %s", async supported => {
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const { object } = scheduler(await env("SCHEDULE"));
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
    const put = (path: string, body: object) => request("PUT", "/v1/" + path, body, { bindings });
    scheduleDb();
    expect((await put("devices/voip", { token, deviceId: supported ? deviceId : undefined })).status).toBe(204);
    expect((await put("devices/push", { token: "cd".repeat(32) })).status).toBe(204);
    const body = { ...rules({ morningMinutes: null }), busy: [event], ladder: { beforeEventDeviceId: deviceId } };
    expect(await (await put("calls/schedule", body)).json()).toEqual({ calls: [{ at: iso(60), kind: "checkin" }] });
    const apple = apns(200);
    vi.setSystemTime(at(60));
    await object.alarm();
    expect(apple).toHaveBeenCalledOnce();
    const init = apple.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("apns-push-type")).toBe(supported ? "voip" : "alert");
    if (typeof init?.body !== "string") throw new Error("missing_body");
    expect(init.body.includes("before_event")).toBe(supported);
    scheduleDb(false);
    expect(await (await put("calls/schedule", { ...body, busy: [{ start: iso(180), end: iso(210) }] })).json())
      .toEqual({ calls: [] });
  });

  it("規則の同期と合意の読み直しを経ても順調の通知と悪化の電話は1日1度ずつ。余計な本文は拒否する", async () => {
    const { object, bindings } = await setup();
    const sync = (view: object) => request("PUT", "/v1/calls/schedule",
      { ...rules({ morningMinutes: null }), ladder: { plan: view } }, { bindings });
    const db = scheduleDb();
    expect((await sync({ ...plan, blocks: [{ ...block, title: "自由文" }] })).status).toBe(400);
    expect((await sync({ ...plan, capacity: 50 })).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
    const results = [];
    for (const [index, level] of ["ok", "ok", "short", "short", "ok", "short"].entries()) {
      vi.setSystemTime(at(index * 60));
      scheduleDb();
      const res = await sync({ date, blocks: [], outlooks: [{ ...outlook, outlook: level }] });
      expect(res.status).toBe(200);
      const apple = apns(200);
      vi.setSystemTime(Date.now() + (level === "short" ? 20 * minute : 1000));
      await object.alarm();
      results.push(...apple.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type")));
      if (level === "short") await object.answered("checkin");
    }
    expect(results).toEqual(["voip", "alert"]);
  });
});

it("APNs は予定の前も合図だけ。通常通知には個人の予定・行動・理由を載せず、持ち越さない", async () => {
  const apple = apns(200);
  const bindings = await env("BEFORE");
  const device = { token, environment: "production" as const };
  const push = { callId: crypto.randomUUID(), expiresAt: new Date(at(1)).toISOString(), kind: "before_event" as const };
  await deliverVoipPush(bindings, device, push);
  for (const kind of ["before_event", "nudge", "at_risk", "on_track"] as const) await deliverCallAlert(bindings, device, kind);
  const sent = apple.mock.calls.map(([, init]) => {
    expect(new Headers(init.headers).get("apns-expiration")).toBe("0");
    if (typeof init.body !== "string") throw new Error("missing_body");
    return JSON.parse(init.body) as unknown;
  });
  expect(sent[0]).toEqual({ aps: {}, ...push, callerName: "FELSMATA" });
  expect(sent.slice(1)).toEqual([
    { title: "FELSMATA", body: "次の予定の準備を確認しよう。" },
    { title: "始める時刻です", body: "今から始められそう？" },
    { title: "FELSMATA", body: "締切までの進め方を見直そう。" },
    { title: "FELSMATA", body: "今の計画なら間に合いそうです。" },
  ].map(alert => ({ aps: { alert, sound: "default" } })));
});

describe("短い電話の着信データ", () => {
  const callId = "00000000-0000-4000-8000-000000000001";
  const other = crypto.randomUUID();
  const base = { aps: {}, callId, callerName: "FELSMATA" };
  beforeEach(() => { vi.spyOn(crypto, "randomUUID").mockReturnValue(callId); });

  function voip(apple: ReturnType<typeof apns>) {
    expect(apple).toHaveBeenCalledOnce();
    const init = apple.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("apns-push-type")).toBe("voip");
    if (typeof init?.body !== "string") throw new Error("missing_voip");
    return init.body;
  }

  it("予定前の合図に種類だけを足す", async () => {
    const { apple, wake } = await setup({ busy: [event], ladder: { beforeEventDeviceId: deviceId } });
    await wake(60);
    expect(JSON.parse(voip(apple))).toEqual({ ...base, kind: "before_event", expiresAt: iso(61), shortCallKind: "before_event" });
  });

  it("促しの合図に行動 ID を添える", async () => {
    const { apple, wake } = await setup();
    await wake(50);
    expect(JSON.parse(voip(apple))).toEqual({ ...base, kind: "nudge", expiresAt: iso(51), shortCallKind: "action", actionId });
  });

  it.each([1, 2])("締切の悪化が %i 件。対象が一つのときだけタスク ID を添える", async count => {
    const rows = [{ ...outlook, taskId: other }, outlook];
    const { object, apple, wake } = await setup({ ladder: { ...active.ladder, plan: { ...plan, outlooks: rows } } });
    const outlooks = rows.map(row => row.taskId === taskId || count === 2 ? { ...row, outlook: "short" as const } : row);
    await object.setRules(rules({ ...active, ladder: { ...active.ladder, plan: { ...plan, outlooks } } }));
    await wake(20);
    expect(JSON.parse(voip(apple))).toEqual({
      ...base, kind: "checkin", expiresAt: iso(21), shortCallKind: "at_risk", ...(count === 1 ? { taskId } : {}),
    });
  });

  it("配信前の再同期で対象が消えたら別の締切が危なくても古い ID を送らない", async () => {
    const overdue = { ...outlook, taskId: other, outlook: "overdue" as const };
    const { object, apple, wake } = await setup();
    const sync = (outlooks: LadderPlan["outlooks"]) =>
      object.setRules(rules({ ...active, ladder: { ...active.ladder, plan: { ...plan, outlooks } } }));
    await sync([{ ...outlook, outlook: "short" }, overdue]);
    await sync([overdue]);
    await wake(20);
    expect(JSON.parse(voip(apple))).toEqual({ ...base, kind: "checkin", expiresAt: iso(21), shortCallKind: "at_risk" });
  });

  it.each(["未申告", "別の端末", "端末 ID なし"])("%s の場合は従来の促しの JSON をそのまま送る", async why => {
    const { object, apple, wake } = await setup(why === "未申告" ? { ladder: { plan } } : {}, why === "別の端末" ? other : deviceId);
    if (why === "端末 ID なし") await object.setDevice(token, "production");
    await wake(50);
    expect(voip(apple)).toBe('{"aps":{},"callId":"00000000-0000-4000-8000-000000000001","kind":"nudge","callerName":"FELSMATA","expiresAt":"2026-12-07T23:51:00.000Z"}');
  });

  it("はしごを使わない旧端末の合意時刻の促しも JSON を変えない", async () => {
    const { object, apple, wake } = await setup({ ladder: undefined });
    await object.setDevice(token, "production");
    await object.setQuestion(start + DAY, start);
    await object.setAgreed([block.start]);
    await wake(45);
    expect(voip(apple)).toBe('{"aps":{},"callId":"00000000-0000-4000-8000-000000000001","kind":"nudge","callerName":"FELSMATA","expiresAt":"2026-12-07T23:46:00.000Z"}');
  });

  it("申告も端末 ID もないときは締切の合図を従来の JSON のまま送る", async () => {
    const { object, apple, wake } = await setup();
    await object.setDevice(token, "production");
    const outlooks = [{ ...outlook, outlook: "short" as const }];
    await object.setRules(rules({ morningMinutes: null, ladder: { plan: { ...plan, outlooks } } }));
    await wake(20);
    expect(voip(apple)).toBe('{"aps":{},"callId":"00000000-0000-4000-8000-000000000001","kind":"checkin","callerName":"FELSMATA","expiresAt":"2026-12-07T23:21:00.000Z"}');
  });
});

describe("アラームの重複と配信結果", () => {
  it("停止中に別々の予定が15件たまっても、復帰時に鳴るのは最新の1件だけ", async () => {
    const busy = Array.from({ length: 15 }, (_, i) => ({ start: iso(90 + i / 10), end: iso(100 + i / 10) }));
    const { object, types, wake } = await setup({ busy, ladder: { beforeEventDeviceId: deviceId } });
    expect(await object.scheduled()).toHaveLength(15);
    await wake(61.5);
    await wake(62);
    expect(types()).toEqual(["voip"]);
    expect(await object.scheduled()).toEqual([]);
  });

  it("合意時刻だけを持つ旧端末の促しも、2分を超えて遅れたら鳴らさない", async () => {
    const { object, types, wake } = await setup({ ladder: undefined });
    await object.setQuestion(start + DAY, start);
    await object.setAgreed([block.start]);
    expect(await object.scheduled()).toEqual([{ at: iso(45), kind: "nudge" }]);
    await wake(48);
    expect(types()).toEqual([]);
  });

  it("遅れた15回分の起動を1回にまとめ、APNs が受け取ってから朝を済みにする", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const { object, values } = await schedulerWithQuestion(await env("COALESCE"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    const before: unknown[] = [];
    const apple = apns(200).mockImplementation(() => {
      before.push(values.get("done"));
      return Promise.resolve(new Response(null, { status: 200 }));
    });
    vi.setSystemTime(at(2));
    await Promise.all(Array.from({ length: 15 }, () => object.alarm()));
    expect(apple).toHaveBeenCalledOnce();
    expect(before).toEqual([undefined]);
    expect(values.get("done")).toEqual({ morning: date });
  });

  it("APNs が拒否した朝は済みと数えず、その日に予約を動かせる", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { object, values } = await schedulerWithQuestion(await env("REJECTED"));
    await object.setDevice(token, "production");
    await object.setRules(rules());
    apns(403, "InvalidProviderToken");
    vi.setSystemTime(at(1));
    await object.alarm();
    expect(values.get("done")).toBeUndefined();
    expect((await object.status()).last?.outcome).toBe("failed");
    await object.setRules(rules({ morningMinutes: 600 }));
    expect((await object.status()).morning).toBe(new Date(at(120)).toISOString());
  });
});

describe("利用者ごとの予約と配信", () => {
  it.each([true, false])("前日に促した行動を翌日の必須に置き直すと、同じ日には一度だけ届く。前日は通知 %s", async quiet => {
    const { object, values, types, wake } = await setup({ ladder: { plan, quietDate: quiet ? date : undefined } });
    await wake(50);
    expect(types()).toEqual([quiet ? "alert" : "voip"]);
    vi.setSystemTime(start + DAY);
    const tomorrow = "2026-12-09";
    const move = (offset: number) => object.setRules(rules({ morningMinutes: null, ladder: { plan: {
      date: tomorrow, blocks: [{ ...block, start: at(offset) + DAY, mustToday: true }],
      outlooks: [{ ...outlook, dueAt: at(300) + DAY }],
    } } }));
    await move(30);
    await wake(1440 + 45);
    await move(90);
    await wake(1440 + 105);
    expect(types()).toEqual([quiet ? "alert" : "voip", "voip"]);
    expect(values.get("contacts")).toMatchObject([
      { key: `action:${date}:${actionId}`, at: at(50) },
      { key: `action:${tomorrow}:${actionId}`, at: at(45) + DAY },
    ]);
  });

  it.each([true, false])("日付なしの古い履歴は記録時の計画日だけ有効。同じ計画日 %s", async sameDay => {
    const { object, values, types, wake } = await setup();
    const previous = { ...answered(at(sameDay ? -60 : -450)), key: `action:${actionId}`, kind: "nudge" };
    values.set("contacts", [previous]);
    await object.setRules(rules(active));
    await wake(50);
    expect(types()).toEqual(sameDay ? [] : ["voip"]);
    expect(values.get("contacts")).toContainEqual(previous);
  });

  it("通常通知で履歴が一杯になっても、未応答の電話を消して同じ日に鳴らさない", async () => {
    const busy = [{ start: iso(40), end: iso(50) }, { start: iso(140), end: iso(150) }];
    const { types, wake, values } = await setup({ busy, ladder: { beforeEventDeviceId: deviceId } });
    const notices = Array.from({ length: ringPolicy.learning.maxRecords - 1 }, (_, i) =>
      ({ ...answered(at(-59) + i), mode: "notify", response: undefined }));
    values.set("contacts", [{ ...answered(at(-60)), response: "missed" }, ...notices]);
    await wake(10);
    await wake(110);
    expect(types()).toEqual(["alert", "alert"]);
    expect(values.get("contacts")).toHaveLength(ringPolicy.learning.maxRecords);
  });

  it("同じ時間帯で3日続けて出なかったら4日目は通知にする。ほかの時間帯では電話できる", async () => {
    const times = [10, 1450, 2890, 4330, 4500];
    const busy = times.map(offset => ({ start: iso(offset + 30), end: iso(offset + 35) }));
    const { types, wake } = await setup({ busy, ladder: { beforeEventDeviceId: deviceId } });
    for (const time of times) await wake(time);
    expect(types()).toEqual(["voip", "voip", "voip", "alert", "voip"]);
  });

  it("未応答の後は朝でも Jev に尋ねず、朝の通話を開ける通知を出す", async () => {
    const { object, apple, types, wake } = await setup({
      morningMinutes: 600, aiConsent: true, busy: [{ start: iso(40), end: iso(45) }], ladder: { beforeEventDeviceId: deviceId },
    });
    await object.setQuestion(start + DAY, start);
    await wake(10);
    await wake(95);
    await wake(120);
    expect(types()).toEqual(["voip", "background", "alert"]);
    const body = apple.mock.calls.at(-1)?.[1].body;
    if (typeof body !== "string") throw new Error("missing_body");
    expect(JSON.parse(body)).toEqual({
      aps: { alert: { title: "今日の段取りを決めよう", body: "電話で、何をいつ始めるか相談しよう。" }, sound: "default" }, callKind: "morning",
    });
  });

  it("応答が続いても短い通話は1日3回まで。44分後は通知にし、45分後は電話に戻す", async () => {
    const times = [10, 54, 55, 100, 145];
    const busy = times.map(offset => ({ start: iso(offset + 30), end: iso(offset + 35) }));
    const { object, types, wake } = await setup({ busy, ladder: { beforeEventDeviceId: deviceId } });
    for (const time of times) {
      await wake(time);
      if (types().at(-1) === "voip") await object.answered("checkin");
    }
    expect(types()).toEqual(["voip", "alert", "voip", "voip", "alert"]);
  });

  it("質問がない日も許可済みの予定だけ30分前に電話する。古い状態画面では既存の種類を返す", async () => {
    const { object, apple, wake } = await setup({ busy: [event], aiConsent: true, ladder: { beforeEventDeviceId: deviceId } });
    expect(await object.scheduled()).toEqual([{ at: iso(60), kind: "checkin" }]);
    await wake(60);
    expect(apple).toHaveBeenCalledOnce();
    expect(apple.mock.calls[0]?.[1].body).toContain('"kind":"before_event"');
    expect((await object.status()).last).toMatchObject({ kind: "checkin", outcome: "sent", decision: "ring" });
  });

  it.each(["未申告", "別の端末", "再登録", "朝に伝えた", "今日は電話しない"])("%s なら予定前は通常通知だけにする", async why => {
    const ladder = { beforeEventDeviceId: why === "未申告" ? undefined : deviceId, quietDate: why === "今日は電話しない" ? date : undefined };
    const { object, types, wake } = await setup({ busy: [{ ...event, coveredInMorning: why === "朝に伝えた" }], ladder },
      why === "別の端末" ? crypto.randomUUID() : deviceId);
    if (why === "再登録") await object.setDevice("ef".repeat(32), "production");
    await wake(60);
    expect(types()).toEqual(["alert"]);
  });

  it("タイマーの開始報告で取り消し、古い規則が再同期されても鳴らさない", async () => {
    const { object, startFocus, wake, alarmAt } = await setup();
    expect(await object.scheduled()).toEqual([{ at: iso(50), kind: "nudge" }]);
    await startFocus(33, { nodeId: actionId });
    const apple = apns(200);
    await object.setRules(rules(active));
    expect(await object.scheduled()).toEqual([]);
    expect(alarmAt()).toBeNull();
    await wake(50);
    expect(apple).not.toHaveBeenCalled();
  });

  it.each([
    ["nodeId", 30], ["stepId", 35], ["nodeId", 90],
  ] as const)("%s で指定した行動だけ促しを止める（予定は %i 分後）", async (field, offset) => {
    const selected = { ...block, actionId: crypto.randomUUID(), start: at(offset) };
    const ladder = { ...active.ladder, plan: { ...plan, blocks: [block, selected] } };
    const { object, startFocus, wake } = await setup({ ladder });
    await startFocus(30, { [field]: selected.actionId.toUpperCase(), completed: false });
    await object.setRules(rules({ ...active, ladder }));
    expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(50) }]);
    const apple = apns(200);
    await wake(50);
    await wake(offset + 20);
    expect(apple).toHaveBeenCalledOnce();
    expect(apple.mock.calls[0]?.[1].body).toContain(`"actionId":"${actionId}"`);
  });

  it.each(["省略", "計画外"])("行動 ID が%sなら開始時刻に最も近い行動の促しを止める", async variant => {
    const later = { ...block, actionId: crypto.randomUUID(), start: at(35) };
    const { object, startFocus } = await setup({ ladder: { plan: { ...plan, blocks: [block, later] } } });
    await startFocus(31, { nodeId: variant === "省略" ? undefined : crypto.randomUUID(), completed: false });
    expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(55) }]);
  });

  it("前の計画日に始めた同じ行動を今日の開始に数えない", async () => {
    const { object, startFocus } = await setup();
    await startFocus(0, { nodeId: actionId, startedAt: iso(-300) });
    expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(50) }]);
  });

  it("計画の同期前に届いた時刻だけの開始と ID 付きの開始を両方読む", async () => {
    const later = { ...block, actionId: crypto.randomUUID(), start: at(90) };
    const { object, startFocus } = await setup({ ladder: undefined });
    await startFocus(30, { completed: false });
    await startFocus(31, { nodeId: later.actionId });
    await object.setRules(rules({ morningMinutes: null, ladder: { plan: { ...plan, blocks: [block, later] } } }));
    expect(await object.scheduled()).toEqual([]);
  });

  it.each([true, false])("ほかの予約がない日も10分で開始の有無を数える。15分後の電話あり %s", async urgent => {
    const blocks = [{ ...block, mustToday: true }];
    const outlooks = urgent ? [outlook] : [];
    const { object, values, types, wake, alarmAt } = await setup({ ladder: { plan: { date, blocks, outlooks } } });
    expect(alarmAt()).toBe(at(40));
    await wake(40);
    expect(values.get("starts")).toMatchObject([{ actionId, started: false }]);
    expect(types()).toEqual([]);
    expect(alarmAt()).toBe(urgent ? at(45) : null);
    if (urgent) await wake(45);
    expect(await object.scheduled()).toEqual([]);
    expect(alarmAt()).toBeNull();
    expect(types()).toEqual(urgent ? ["voip"] : []);
  });

  it("開始報告1件を、隣り合う2つの行動で重複して数えない", async () => {
    const later = { ...block, start: at(55), actionId: crypto.randomUUID() };
    const { object, values } = await setup({ ladder: { plan: { ...plan, blocks: [block, later] } } });
    vi.setSystemTime(at(30));
    await object.focusStarted(at(30));
    await object.focusStarted(at(30));
    expect(values.get("starts")).toMatchObject([{ actionId, started: true }]);
    expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(75) }]);
  });

  it("開始の促しは2分を超えて遅れたら捨て、同じ行動を移動しても2回は鳴らさない", async () => {
    const { object, types, wake } = await setup();
    await wake(53);
    expect(types()).toEqual([]);
    expect((await object.status()).last).toBeNull();
    for (const offset of [100, 180]) {
      await object.setRules(rules({ morningMinutes: null, ladder: { plan: { ...plan, blocks: [{ ...block, start: at(offset) }] } } }));
      await wake(offset + 20);
    }
    expect(types()).toEqual(["voip"]);
  });

  it("遅れが2分以内でも、締切を過ぎた行動では鳴らさない", async () => {
    const outlooks = [{ ...outlook, dueAt: at(46) }];
    const { object, types, wake } = await setup({ ladder: { plan: { ...plan, outlooks } } });
    expect(await object.scheduled()).toEqual([{ at: iso(45), kind: "nudge" }]);
    await wake(46);
    expect(types()).toEqual([]);
    expect((await object.status()).last).toBeNull();
  });

  it("初回設定が済むまで、または電話の許可を切った後は新しい用件も送信しない", async () => {
    const { object, types, wake } = await setup({ busy: [event] });
    await object.setRingForCalls(false, start);
    expect(await object.scheduled()).toEqual([]);
    await wake(50);
    await wake(60);
    expect(types()).toEqual([]);
  });
});

describe("本人の操作", () => {
  const empty = { ...active, ladder: { ...active.ladder, plan: { ...plan, blocks: [] } } };

  it.each([
    ["too_big", "split"], ["wrong_place", "suggest_place"], ["unclear", "rephrase"],
    ["low_capacity", "redistribute"], ["interrupted", "keep"],
  ])("今はしないの後に行動が計画から消えても同じ日の理由 %s を追記し %s を返す", async (reason, next) => {
    const { object, post, values } = await setup();
    vi.setSystemTime(at(30));
    const db = fakeDb();
    const declined = await post("not-started", { actionId });
    expect(declined.status).toBe(200);
    expect(await declined.json()).toEqual({ next: "keep" });
    await object.setRules(rules(empty));
    const other = reason === "too_big" ? "low_capacity" : "too_big";
    for (const answer of [reason, reason, other]) {
      const response = await post("not-started", { actionId, reason: answer });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ next });
      expect(values.get("starts")).toEqual([{ actionId, taskId, at: block.start, started: false, declined: true, declinedAt: at(30), reason }]);
    }
    expect(await (await post("not-started", { actionId })).json()).toEqual({ next: "keep" });
    expect((await post("not-started", { actionId: crypto.randomUUID(), reason: "too_big" })).status).toBe(404);
    expect(db).not.toHaveBeenCalled();
  });

  it("今はしないの再送は、行動が計画から消えた後も keep を返し、記録を変えない", async () => {
    const { object, post, values } = await setup();
    vi.setSystemTime(at(30));
    fakeDb();
    expect((await post("not-started", { actionId })).status).toBe(200);
    await object.setRules(rules(empty));
    const retried = await post("not-started", { actionId });
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ next: "keep" });
    expect(values.get("starts")).toEqual([{ actionId, taskId, at: block.start, started: false, declined: true, declinedAt: at(30) }]);
  });

  it("計画に残る行動でも最初の理由と次の手を保つ", async () => {
    const { post, values } = await setup();
    fakeDb();
    for (const reason of ["too_big", "low_capacity"]) {
      const response = await post("not-started", { actionId, reason });
      expect(await response.json()).toEqual({ next: "split" });
    }
    expect(await (await post("not-started", { actionId })).json()).toEqual({ next: "keep" });
    expect(values.get("starts")).toMatchObject([{ actionId, declined: true, reason: "too_big" }]);
  });

  it("本人が見送っていない未開始記録への理由の追記は拒む", async () => {
    const { object, post, values, wake } = await setup();
    await wake(40);
    await object.setRules(rules(empty));
    fakeDb();
    expect((await post("not-started", { actionId, reason: "too_big" })).status).toBe(404);
    expect(values.get("starts")).toEqual([{ actionId, at: block.start, started: false }]);
  });

  it("前の計画日の見送りには理由を追記しない", async () => {
    const { object, post, values } = await setup();
    fakeDb();
    expect((await post("not-started", { actionId })).status).toBe(200);
    vi.setSystemTime(start + DAY);
    await object.setRules(rules({ morningMinutes: null, ladder: { plan: { date: "2026-12-09", blocks: [], outlooks: [] } } }));
    expect((await post("not-started", { actionId, reason: "low_capacity" })).status).toBe(404);
    expect(values.get("starts")).toEqual([{ actionId, taskId, at: block.start, started: false, declined: true, declinedAt: start }]);
  });

  it.each([
    ["too_big", "split"], ["wrong_place", "suggest_place"], ["unclear", "rephrase"],
    ["low_capacity", "redistribute"], ["interrupted", "keep"], [undefined, "keep"],
  ])("今はしない。理由 %s は %s を1度だけ記録し、再同期後も着信しない", async (reason, next) => {
    const { object, values, post, wake } = await setup();
    vi.setSystemTime(at(30));
    const db = fakeDb();
    for (let i = 0; i < 2; ++i) {
      const response = await post("not-started", { actionId, reason });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ next });
    }
    expect(db).not.toHaveBeenCalled();
    expect(values.get("starts")).toMatchObject([{ actionId, started: false, declined: true, ...(reason ? { reason } : {}) }]);
    await object.setRules(rules(active));
    expect(await object.scheduled()).toEqual([]);
    const apple = apns(200);
    await wake(50);
    expect(apple).not.toHaveBeenCalled();
  });

  it("予定にない行動や自由文を記録しない", async () => {
    const { post, values } = await setup();
    fakeDb();
    expect((await post("not-started", { actionId, reason: "自由文" })).status).toBe(400);
    expect((await post("not-started", { actionId, title: "自由文" })).status).toBe(400);
    expect((await post("not-started", { actionId: crypto.randomUUID(), reason: "wrong_place" })).status).toBe(404);
    expect((await post("ring-response", { callId: crypto.randomUUID(), response: "declined" })).status).toBe(404);
    expect(values.has("starts")).toBe(false);
  });

  it.each(["answered", "declined", "missed", undefined])("未着手の電話に対する %s と開始を別に数え、次の着信を選ぶ", async response => {
    const { apple, object, values, wake, post } = await setup({ busy: [{ start: iso(140), end: iso(150) }] });
    await wake(50);
    const body = apple.mock.calls[0]?.[1].body;
    if (typeof body !== "string") throw new Error("missing_voip");
    const { callId } = JSON.parse(body) as { callId: string };
    const db = fakeDb();
    if (response) {
      const result = await post("ring-response", { callId, response });
      expect(result.status).toBe(204);
    }
    expect(db).not.toHaveBeenCalled();
    expect(values.get("starts")).toMatchObject([{ actionId, started: false }]);
    if (response === "answered") {
      vi.setSystemTime(at(51));
      await object.focusStarted(at(51));
      expect(values.get("starts")).toMatchObject([{ actionId, started: true }]);
    }
    const push = apns(200);
    await wake(110);
    expect(push).toHaveBeenCalledOnce();
    expect(new Headers(push.mock.calls[0]?.[1].headers).get("apns-push-type")).toBe(response === "answered" ? "voip" : "alert");
  });
});

describe("送信直前の照合と応答の確定", () => {
  it("同じ時刻に別の予定の電話が置かれたら元の用件を別環境へ送らない", async () => {
    const { object, apple, types, wake } = await setup({ busy: [event], ladder: { beforeEventDeviceId: deviceId } });
    apple.mockImplementationOnce(async () => {
      const busy = [{ start: iso(100), end: iso(120), prepareAt: iso(66) }];
      await object.setRules(rules({ morningMinutes: null, busy, ladder: { beforeEventDeviceId: deviceId } }));
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });
    await wake(60);
    expect(types()).toEqual(["voip"]);
    expect((await object.status()).last).toBeNull();
  });

  it("送信直前に同じ行動を見送ったら残っている予約でも別環境へ送らない", async () => {
    const { object, apple, types, wake } = await setup();
    apple.mockImplementationOnce(async () => {
      await object.notStarted({ actionId });
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });
    await wake(50);
    expect(types()).toEqual(["voip"]);
    expect((await object.status()).last).toBeNull();
  });

  it("応答済みの後に辞退が届いても、次の予定前の電話を通知に下げない", async () => {
    const { object, types, values, wake } = await setup({ busy: [{ start: iso(140), end: iso(150) }] });
    const callId = crypto.randomUUID();
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(callId);
    await wake(50);
    expect(await object.ringResponse(callId, "answered")).toBe(true);
    vi.setSystemTime(at(51));
    expect(await object.ringResponse(callId, "declined")).toBe(true);
    await wake(110);
    expect(types()).toEqual(["voip", "voip"]);
    expect(values.get("contacts")).toMatchObject([{ response: "answered", answeredAt: at(50) }, { mode: "ring" }]);
  });

  it.each([
    ["missed", "answered", "missed"], ["missed", "declined", "declined"], ["declined", "answered", "declined"],
  ] as const)("既存の応答順を保つ。%s の後に %s が届いたら %s", async (first, second, response) => {
    const { object, values, wake } = await setup();
    const callId = crypto.randomUUID();
    vi.spyOn(crypto, "randomUUID").mockReturnValueOnce(callId);
    await wake(50);
    expect(await object.ringResponse(callId, first)).toBe(true);
    expect(await object.ringResponse(callId, second)).toBe(true);
    expect(values.get("contacts")).toMatchObject([{ response }]);
  });

  it("端末の応答報告が届かなくても nudge の通話開始で着信への応答を記録する", async () => {
    const { object, types, values, wake } = await setup({ busy: [{ start: iso(140), end: iso(150) }] });
    await wake(50);
    await object.answered("nudge");
    expect(values.get("contacts")).toMatchObject([{ kind: "nudge", response: "answered", answeredAt: at(50) }]);
    await wake(110);
    expect(types()).toEqual(["voip", "voip"]);
  });
});

describe("上流の障害と本人の割り込み", () => {
  const anchorRules = { morningMinutes: 481, aiConsent: true, ladder: {} };
  it.each([true, false])("通話で頼んだ日は再同期しても朝夜を通知にし、翌朝に電話を戻す。はしごあり %s", async enabled => {
    const settings = { morningMinutes: 505, eveningMinutes: 1260, ladder: enabled ? {} : undefined };
    const { object, types, wake } = await setup(settings);
    await object.setQuestion(start + 2 * DAY, start);
    await object.quietFromCall(crypto.randomUUID(), start);
    await object.setRules(rules(settings));
    await wake(25);
    await wake(780);
    await wake(1440 + 25);
    expect(types()).toEqual(["alert", "alert", "voip"]);
  });

  it.each([true, false])("通話で頼んだ静かな日を本人が再開したら、その日の夜から電話に戻す。再開は繰り返しても同じ。はしごあり %s", async enabled => {
    const settings = { morningMinutes: 505, eveningMinutes: 1260, ladder: enabled ? {} : undefined };
    const { object, values, apple, types, wake, bindings } = await setup(settings);
    await object.setQuestion(start + 2 * DAY, start);
    await object.quietFromCall(crypto.randomUUID(), start);
    await object.setRules(rules(settings));
    await wake(25);
    expect(values.get("quietPlanDate")).toBe(date);
    fakeDb();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await request("DELETE", "/v1/calls/quiet", undefined, { bindings })).status).toBe(204);
    }
    expect(values.has("quietPlanDate")).toBe(false);
    vi.stubGlobal("fetch", apple);
    await wake(780);
    expect(types()).toEqual(["alert", "voip"]);
  });

  it("同じ通話の終了を送り直しても、本人が再開した静かな日を置き直さない。別の通話で頼めばまた静かにする", async () => {
    const { object, values } = await setup({ morningMinutes: 505 });
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    await object.quietFromCall(first, start);
    await object.quietFromCall(first, start);
    expect(await object.quietDay(start)).toBe(date);
    await object.resumeCalls();
    await object.quietFromCall(first, start);
    expect(values.has("quietPlanDate")).toBe(false);
    expect(await object.quietDay(start)).toBeUndefined();
    await object.quietFromCall(second, start);
    expect(await object.quietDay(start)).toBe(date);
    await object.resumeCalls();
    await object.quietFromCall(first, start);
    await object.quietFromCall(second, start);
    expect(values.has("quietPlanDate")).toBe(false);
  });

  it.each(["時間帯が変わっても", "サインアウトして入り直しても"])("再開したあとに%s、同じ通話の終了の送り直しで静かな日を置き直さない", async change => {
    const { object, values } = await setup({ morningMinutes: 505 });
    const call = crypto.randomUUID();
    await object.quietFromCall(call, start);
    await object.resumeCalls();
    if (change === "サインアウトして入り直しても") await object.clear();
    await object.setRules(rules({ ...active, morningMinutes: 505, timeZone: change === "時間帯が変わっても" ? "America/Los_Angeles" : "Asia/Tokyo" }));
    await object.quietFromCall(call, start);
    expect(values.has("quietPlanDate")).toBe(false);
  });

  it("静かな日は本人の時間帯の計画日で決め、前の計画日に始めた通話では置かず、計画日が替われば返さない", async () => {
    const { object, values } = await setup({ morningMinutes: 505, timeZone: "America/Los_Angeles" });
    await object.quietFromCall(crypto.randomUUID(), start - DAY);
    expect(values.has("quietPlanDate")).toBe(false);
    await object.quietFromCall(crypto.randomUUID(), start);
    expect([await object.quietDay(start), await object.quietDay(start - DAY)]).toEqual(["2026-12-07", undefined]);
    vi.setSystemTime(start + DAY);
    expect(await object.quietDay(start)).toBeUndefined();
  });

  it("通話で頼んだ静かな日はサインアウトで消す", async () => {
    const { object, types, wake } = await setup(anchorRules);
    await object.quietFromCall(crypto.randomUUID(), start);
    await object.clear();
    await object.setDevice(token, "production");
    await object.setRules(rules({ morningMinutes: 481 }));
    await object.setQuestion(start + DAY, start);
    await wake(1);
    expect(types()).toEqual(["voip"]);
  });

  it("旧端末でも通話で頼んだ日は9:45の合意と12:10の声かけを通知にし、翌日は電話に戻す", async () => {
    const settings = { morningMinutes: null, ladder: undefined, checkinAfter: [iso(240), iso(1440 + 240)] };
    const { object, types, wake } = await setup(settings);
    await object.setQuestion(start + 2 * DAY, start);
    await object.setAgreed([at(90), at(1440 + 90)]);
    await object.quietFromCall(crypto.randomUUID(), start);
    await object.setRules(rules(settings));
    for (const time of [105, 250, 1440 + 105, 1440 + 250]) await wake(time);
    expect(types()).toEqual(["alert", "alert", "voip", "voip"]);
  });

  it("旧端末の合意の再送前に静かな日を頼まれたら、別環境の電話はやめて通知を送る", async () => {
    const { object, apple, types, wake } = await setup({ morningMinutes: null, ladder: undefined });
    await object.setQuestion(start + DAY, start);
    await object.setAgreed([at(90)]);
    apple.mockImplementationOnce(async () => {
      await object.quietFromCall(crypto.randomUUID(), Date.now());
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });
    await wake(105);
    await wake(106);
    expect(types()).toEqual(["voip", "alert"]);
  });

  it.each([true, false])("電話端末が外れたら Jev を呼ばず、通知の登録がある場合だけ通知。登録あり %s", async push => {
    const { object, values, types, wake } = await setup(anchorRules);
    await object.setQuestion(start + DAY, start);
    await object.removeDevice(token);
    if (!push) await object.removeDevice("cd".repeat(32), "push");
    await wake(1);
    expect(types()).toEqual(push ? ["alert"] : []);
    expect(values.has("contacts")).toBe(push);
    expect(values.has("done")).toBe(push);
  });

  it("APNs の返事を待つ間に本人が朝の電話に出たら、次の通話で未応答として聞かない", async () => {
    const { object, apple, wake } = await setup({ morningMinutes: 481, ladder: {} });
    await object.setQuestion(start + DAY, start);
    apple.mockImplementationOnce(async (_, init) => {
      if (typeof init.body !== "string") throw new Error("missing_voip");
      const { callId } = JSON.parse(init.body) as { callId: string };
      await object.ringResponse(callId, "answered");
      return new Response(null, { status: 200 });
    });
    await wake(1);
    await wake(3);
    expect(apple).toHaveBeenCalledOnce();
    expect(await object.answered("manual")).toBeUndefined();
  });

  it("Jev に開始や未応答の内訳を送らず、障害時も規則で朝の電話を一度だけ送る", async () => {
    const { apple, object, values, wake } = await setup({ ...anchorRules, morningMinutes: 525, ladder: { plan, intensity: "gentle" } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await object.notStarted({ actionId, reason: "low_capacity" })).toBe("redistribute");
    await object.setQuestion(start + DAY, start);
    apple.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await wake(45);
    expect(apple).toHaveBeenCalledTimes(2);
    const first = apple.mock.calls[0]?.[1].body;
    if (typeof first !== "string") throw new Error("missing_jev");
    for (const field of ["low_capacity", "gentle", actionId, taskId, "todayMinutes"]) expect(first).not.toContain(field);
    expect(values.get("done")).toEqual({ morning: date });
    expect((await object.status()).last).toMatchObject({ decision: "ring", decisionSource: "default", outcome: "sent" });
    await object.setRules(rules({ ...anchorRules, morningMinutes: 540 }));
    await wake(60);
    await object.setRules(rules({ ...anchorRules, morningMinutes: 590 }));
    await wake(110);
    expect(apple).toHaveBeenCalledTimes(2);
    const request = JSON.parse(first) as { state: Record<string, unknown> };
    expect(Object.keys(request.state).sort()).toEqual([
      "call_kind", "day_type", "last_missed_reason", "missed_streak", "place", "place_freshness",
      "recent_answer_rate", "until_next_event", "wake_offset",
    ]);
  });

  it("静かな時間には Jev にも APNs にも送らず、配信の記録も作らない", async () => {
    const { object, values, apple, wake } = await setup(anchorRules);
    await object.setQuestion(start + DAY, start);
    await object.setRules({ ...rules(anchorRules), morningCallAuto: false, wakeMinutes: 550 });
    await wake(1);
    expect(apple).not.toHaveBeenCalled();
    expect(values.has("contacts")).toBe(false);
    expect(values.has("done")).toBe(false);
    expect((await object.status()).last).toBeNull();
  });

  it.each([403, 429, 503])("禁止時間の後に出した締切前の通知が%sでも、集中待ちに戻して毎秒起こさない", async status => {
    const urgent = { ...block, start: at(35), mustToday: true };
    const current = { date, blocks: [urgent], outlooks: [{ ...outlook, dueAt: at(63) }] };
    const { object, wake, apple, types, alarmAt } = await setup({
      avoidCalls: [{ start: iso(48), end: iso(55) }], ladder: { plan: current },
    });
    vi.setSystemTime(at(35));
    await object.focusStarted(Date.now(), crypto.randomUUID(), 25);
    await wake(50);
    expect(alarmAt()).toBe(at(55));
    apple.mockResolvedValueOnce(new Response(null, { status }));
    await wake(55);
    expect(types()).toEqual(["alert"]);
    expect(await object.scheduled()).toEqual([]);
    expect(alarmAt()).toBeNull();
  });

  it.each([503, "通信失敗"])("8:00の無音同期が%sでも、同期は一度で8:25の電話と8:55の必須行動は届く", async failure => {
    const settings = {
      morningMinutes: 505,
      ladder: { plan: { date, blocks: [{ ...block, start: at(40), mustToday: true }], outlooks: [{ ...outlook, dueAt: at(720) }] } },
    };
    const { object, apple, types, wake } = await setup(settings);
    await object.setQuestion(start + DAY, start);
    if (failure === 503) apple.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status: 503 }));
    else apple.mockRejectedValueOnce(new TypeError("offline"));
    await wake(0);
    await object.setRules(rules(settings));
    await wake(1);
    await wake(25);
    await wake(55);
    expect(types()).toEqual(["background", "voip", "alert"]);
    expect((await object.status()).rings.map(row => [row.at, row.kind, row.outcome])).toEqual([
      [iso(55), "nudge", "sent"], [iso(25), "morning", "sent"],
    ]);
  });

  it.each([0, 403, 429, 503])("APNs の %s では他の用件を保留し、朝の電話は10分後に一度だけ通知にする", async status => {
    const { object, values, apple, types, wake, post } = await setup({
      morningMinutes: 481, busy: [{ start: iso(80), end: iso(90) }, { start: iso(150), end: iso(170) }],
      ladder: { beforeEventDeviceId: deviceId },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await object.setQuestion(start + DAY, start);
    if (!status) apple.mockRejectedValueOnce(new TypeError("offline"));
    else apple.mockResolvedValueOnce(Response.json({ reason: status === 403 ? "InvalidProviderToken" : "ServiceUnavailable" }, { status }));
    await wake(1);
    expect(values.has("done")).toBe(false);
    expect(values.get("contacts")).toMatchObject([{ state: status ? "failed" : "uncertain" }]);
    expect((await object.status()).last?.outcome).toBe("failed");
    await object.setAgreed([]);
    await wake(10);
    expect(apple).toHaveBeenCalledOnce();
    await wake(11);
    await wake(50);
    expect(types()).toEqual(["voip", "alert"]);
    expect(values.get("done")).toEqual({ morning: date });
    expect(values.get("contacts")).toMatchObject([
      { state: status ? "failed" : "uncertain" }, { mode: "notify", state: "accepted" },
    ]);
    expect((await object.status()).last).toMatchObject({ at: iso(11), outcome: "sent", decision: "notify" });
    if (status) return;
    await wake(120);
    expect(new Headers(apple.mock.calls.at(-1)?.[1].headers).get("apns-push-type")).toBe("alert");
    const body = apple.mock.calls[0]?.[1].body;
    if (typeof body !== "string") throw new Error("missing_voip");
    const { callId } = JSON.parse(body) as { callId: string };
    fakeDb();
    expect((await post("ring-response", { callId, response: "answered" })).status).toBe(204);
    expect(values.get("contacts")).toMatchObject([
      { state: "accepted", response: "answered" }, { mode: "notify" }, { mode: "notify" },
    ]);
  });

  it.each([["503", 503], ["通信失敗", 0]] as const)("朝の電話が%sで保留した1時間に重なる締切相談と締切当日の行動は、保留が明けてから45分おきに通知する", async (_, status) => {
    const later = { taskId: crypto.randomUUID(), actionId: crypto.randomUUID(), start: at(60), mustToday: true };
    const planWith = (first: "tight" | "short") => ({
      date, blocks: [{ ...block, start: at(50), mustToday: true }, later],
      outlooks: [{ ...outlook, dueAt: at(720), outlook: first }, { ...outlook, taskId: later.taskId, dueAt: at(720) }],
    });
    const { object, values, apple, types, wake } = await setup({ morningMinutes: 505, ladder: { plan: planWith("tight") } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await object.setQuestion(start + DAY, start);
    if (status) apple.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status }));
    else apple.mockRejectedValueOnce(new TypeError("offline"));
    await wake(25);
    await wake(35);
    vi.setSystemTime(at(40));
    await object.setRules(rules({ ...active, morningMinutes: 505, ladder: { plan: planWith("short") } }));
    for (const minute of [60, 65, 75]) await wake(minute);
    expect(types()).toEqual(["voip", "alert"]);
    for (const minute of [85, 130, 175]) await wake(minute);
    const sent = (values.get("contacts") as ContactRecord[]).filter(item => item.mode === "notify" && item.kind !== "morning");
    expect(sent.map(item => [item.key, item.at, item.state])).toEqual([
      [`at_risk:${date}`, at(85), "accepted"],
      [`action:${date}:${actionId}`, at(130), "accepted"],
      [`action:${date}:${later.actionId}`, at(175), "accepted"],
    ]);
  });

  it.each([["503", false, 503], ["通信失敗", false, 0], ["通信失敗", true, 0]] as const)(
    "締切当日の行動の電話が%sなら保留が明けてから一度だけ通知する。応答が届いていれば通知しない。応答 %s", async (_, answered, status) => {
    const { object, values, apple, types, wake } = await setup({
      ladder: { plan: { date, blocks: [{ ...block, start: at(40), mustToday: true }], outlooks: [{ ...outlook, dueAt: at(720) }] } },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    if (status) apple.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status }));
    else apple.mockRejectedValueOnce(new TypeError("offline"));
    await wake(55);
    expect(types()).toEqual(["voip"]);
    if (answered) {
      const body = apple.mock.calls[0]?.[1].body;
      if (typeof body !== "string") throw new Error("missing_voip");
      expect(await object.ringResponse((JSON.parse(body) as { callId: string }).callId, "answered")).toBe(true);
    }
    for (const minute of [65, 115, 116, 160]) await wake(minute);
    expect(types()).toEqual(answered ? ["voip"] : ["voip", "alert"]);
    if (answered) return;
    expect((values.get("contacts") as ContactRecord[]).at(-1)).toMatchObject({
      key: `action:${date}:${actionId}`, at: at(115), mode: "notify", state: "accepted",
    });
  });

  it("通信失敗に見えた電話でも10分以内に応答が届けば通知を取り消す", async () => {
    const { object, apple, types, wake } = await setup({ morningMinutes: 481, ladder: {} });
    await object.setQuestion(start + DAY, start);
    apple.mockRejectedValueOnce(new TypeError("offline"));
    await wake(1);
    const body = apple.mock.calls[0]?.[1].body;
    if (typeof body !== "string") throw new Error("missing_voip");
    const { callId } = JSON.parse(body) as { callId: string };
    await wake(3);
    expect(await object.ringResponse(callId, "answered")).toBe(true);
    await wake(11);
    expect(types()).toEqual(["voip"]);
  });

  it("環境を切り替える直前に開始が届いたら、古い世代で再送しない", async () => {
    const { object, values, apple, wake } = await setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apple.mockImplementationOnce(async () => {
      await object.focusStarted(at(50));
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });
    await wake(50);
    expect(apple).toHaveBeenCalledOnce();
    expect(values.get("contacts")).toEqual([]);
    expect((await object.status()).last).toBeNull();
  });
});

describe("同じ時刻に重なった連絡", () => {
  const urgent = (offset: number) => ({ taskId: crypto.randomUUID(), actionId: crypto.randomUUID(), start: at(offset), mustToday: true });
  const due = (row: { taskId: string }) => ({ ...outlook, taskId: row.taskId, dueAt: at(720) });
  const sent = (values: Map<string, unknown>) => (values.get("contacts") as ContactRecord[])
    .map(item => [item.key, (item.at - start) / minute, item.mode, item.state]);

  it("朝の電話が503で通知へ回る8:35に締切当日の行動が重なっても、朝の通知を出し、行動は保留が明けてから通知する", async () => {
    const must = urgent(20);
    const { object, values, apple, wake } = await setup({
      morningMinutes: 505, ladder: { plan: { date, blocks: [must], outlooks: [due(must)] } },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await object.setQuestion(start + DAY, start);
    apple.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status: 503 }));
    for (const offset of [25, 35, 85]) await wake(offset);
    expect(sent(values)).toEqual([
      [`morning:${date}`, 25, "ring", "failed"], [`morning:${date}`, 35, "notify", "accepted"],
      [`action:${date}:${must.actionId}`, 85, "notify", "accepted"],
    ]);
  });

  it("静かな日に締切当日の行動を45分後へ回しても、同じ8:25の朝は通知で出す", async () => {
    const [first, second] = [urgent(-10), urgent(10)];
    const { object, values, wake } = await setup({
      morningMinutes: 505, ladder: { quietDate: date, plan: { date, blocks: [first, second], outlooks: [due(first), due(second)] } },
    });
    await object.setQuestion(start + DAY, start);
    for (const offset of [5, 25, 50]) await wake(offset);
    expect(sent(values)).toEqual([
      [`action:${date}:${first.actionId}`, 5, "notify", "accepted"], [`morning:${date}`, 25, "notify", "accepted"],
      [`action:${date}:${second.actionId}`, 50, "notify", "accepted"],
    ]);
  });

  it("後へ回した締切の相談が遅れた起動で不要になっても、同じ時刻へ回した締切当日の行動は通知する", async () => {
    const [first, second] = [urgent(-10), urgent(10)];
    const other = crypto.randomUUID();
    const view = (level: "tight" | "short") => ({ quietDate: date, plan: { date, blocks: [first, second], outlooks: [
      due(first), due(second), { ...outlook, taskId: other, dueAt: at(51), outlook: level },
    ] } });
    const { object, values, wake } = await setup({ ladder: view("tight") });
    vi.setSystemTime(at(1));
    await object.setRules(rules({ ...active, ladder: view("short") }));
    for (const offset of [5, 21, 25, 51.5]) await wake(offset);
    expect(sent(values)).toEqual([
      [`action:${date}:${first.actionId}`, 5, "notify", "accepted"], [`action:${date}:${second.actionId}`, 51.5, "notify", "accepted"],
    ]);
  });

  it.each([[60, 125], [80, 70]])("朝と締切当日の行動が8:25に重なり、8:00から%i分後に予定が始まる日も、45分後へ回した朝の通知を%i分後に出す", async (eventStart, notified) => {
    const must = urgent(10);
    const { object, values, wake } = await setup({
      morningMinutes: 505, busy: [{ start: iso(eventStart), end: iso(120) }],
      ladder: { plan: { date, blocks: [must], outlooks: [due(must)] } },
    });
    await object.setQuestion(start + DAY, start);
    for (const offset of [25, notified]) await wake(offset);
    expect(sent(values)).toEqual([
      [`action:${date}:${must.actionId}`, 25, "ring", "accepted"], [`morning:${date}`, notified, "notify", "accepted"],
    ]);
  });

  it("別環境への再送の前に静かな日を頼まれたら、電話をやめて1秒後に通知を送る", async () => {
    const { object, apple, types, wake } = await setup();
    apple.mockImplementationOnce(async () => {
      await object.quietFromCall(crypto.randomUUID(), Date.now());
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });
    await wake(50);
    await wake(50 + 1 / 60);
    expect(types()).toEqual(["voip", "alert"]);
  });

  async function follow({ object, alarmAt }: Awaited<ReturnType<typeof setup>>, until: number) {
    let runs = 0;
    for (let next = alarmAt(); next !== null && next <= at(until); next = alarmAt()) {
      expect(++runs).toBeLessThan(50);
      vi.setSystemTime(Math.max(next, Date.now()));
      await object.alarm();
    }
    vi.setSystemTime(at(until));
  }

  it.each(["9:20まで", "終日"])("朝の電話を決めている間に、準備が8:45からの%sの予定が消えて朝の時刻も変わったら、空いた8:50に締切当日の行動を通知する", async span => {
    const [first, second] = [urgent(-10), urgent(10)];
    const busy = [{ start: iso(75), end: iso(span === "終日" ? 960 : 80), prepareAt: iso(45) }];
    const view = (quietDate?: string, morningMinutes = 505) => ({ morningMinutes, aiConsent: true, ladder: { quietDate, plan: {
      date, blocks: [first, second], outlooks: [due(first), { ...due(second), dueAt: at(58) }],
    } } });
    const state = await setup({ ...view(date), busy });
    const { object, values, apple, wake } = state;
    await object.setQuestion(start + DAY, start);
    await wake(5);
    await object.setRules(rules({ ...active, ...view(), busy }));
    vi.setSystemTime(at(6));
    await object.focusStarted(at(6), crypto.randomUUID(), 50);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url !== "https://api.typesafe.ai/v1/systemone") return apple(url, init);
      await object.setRules(rules({ ...active, ...view(undefined, 600) }));
      return Response.json(ringAnswer("ring"));
    });
    await follow(state, 59);
    expect(sent(values)).toEqual([
      [`action:${date}:${first.actionId}`, 5, "notify", "accepted"], [`action:${date}:${second.actionId}`, 50, "notify", "accepted"],
    ]);
  });

  it("朝の電話が503で通知へ回った8:35の起動が1分遅れ、8:36の予定前の連絡と重なっても、朝の通知を出す", async () => {
    const must = urgent(20);
    const { object, values, apple, wake } = await setup({
      morningMinutes: 505, busy: [{ start: iso(66), end: iso(79) }], ladder: { plan: { date, blocks: [must], outlooks: [due(must)] } },
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await object.setQuestion(start + DAY, start);
    apple.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status: 503 }));
    for (const offset of [25, 36, 85]) await wake(offset);
    expect(sent(values)).toEqual([
      [`morning:${date}`, 25, "ring", "failed"], [`morning:${date}`, 36, "notify", "accepted"],
      [`action:${date}:${must.actionId}`, 85, "notify", "accepted"],
    ]);
  });

  it("静かな日に8:25の朝の起動が1分遅れて締切当日の行動と重なり、APNsが9:20まで503でも、行動は保留が明ける9:26に通知する", async () => {
    const must = urgent(11);
    const state = await setup({ morningMinutes: 505, ladder: { quietDate: date, plan: {
      date, blocks: [must], outlooks: [{ ...due(must), dueAt: at(110) }],
    } } });
    const { object, values, apple, wake } = state;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await object.setQuestion(start + DAY, start);
    apple.mockImplementation(() => Promise.resolve(Date.now() < at(80)
      ? Response.json({ reason: "ServiceUnavailable" }, { status: 503 }) : new Response(null, { status: 200 })));
    await wake(26);
    await follow(state, 115);
    expect(sent(values)).toEqual([
      [`action:${date}:${must.actionId}`, 26, "notify", "failed"], [`action:${date}:${must.actionId}`, 86, "notify", "accepted"],
    ]);
  });

  it.each([
    ["10:00までの予定が入ったままなら10:05へ移して", 120, false, 125], ["10:00までの予定が消えたら元の9:10に", 120, true, 70],
    ["今日の残りを埋める予定が消えたら元の9:10に", 960, true, 70],
  ] as const)("9:10へ回した朝の通知の前に、準備が9:05からの予定が入っても、%s出す", async (_, end, removed, notified) => {
    const must = urgent(10);
    const view = { morningMinutes: 505, ladder: { plan: { date, blocks: [must], outlooks: [due(must)] } } };
    const state = await setup(view);
    const { object, values, wake } = state;
    await object.setQuestion(start + DAY, start);
    await wake(25);
    vi.setSystemTime(at(40));
    await object.setRules(rules({ ...active, ...view, busy: [{ start: iso(105), end: iso(end), prepareAt: iso(65) }] }));
    vi.setSystemTime(at(50));
    if (removed) await object.setRules(rules({ ...active, ...view }));
    await follow(state, 135);
    expect(sent(values).filter(([key]) => key === `morning:${date}`)).toEqual([[`morning:${date}`, notified, "notify", "accepted"]]);
  });

  it("9:10に別の締切当日の行動の電話を送っている間に9:12からの予定が届いても、朝の通知は9:55の1件だけにする", async () => {
    const [first, second] = [urgent(10), urgent(55)];
    const view = { morningMinutes: 505, ladder: { plan: { date, blocks: [first, second], outlooks: [first, second].map(due) } } };
    const state = await setup(view);
    const { object, values, apple, wake } = state;
    await object.setQuestion(start + DAY, start);
    await wake(25);
    await object.answered("nudge");
    await follow(state, 69);
    apple.mockImplementationOnce(async () => {
      await object.setRules(rules({ ...active, ...view, busy: [{ start: iso(72), end: iso(80) }] }));
      return new Response(null, { status: 200 });
    });
    await follow(state, 70);
    expect((await object.scheduled()).filter(call => call.kind === "morning" && call.at < iso(800))).toEqual([{ kind: "morning", at: iso(115) }]);
    await follow(state, 130);
    expect(sent(values).filter(([key]) => key === `morning:${date}`)).toEqual([[`morning:${date}`, 115, "notify", "accepted"]]);
  });

  describe("別環境への再送の前に", () => {
    const worsened = (blocks: ReturnType<typeof urgent>[], level: "tight" | "short") => ({ ladder: { plan: {
      date, blocks, outlooks: blocks.map((row, index) => ({ ...due(row), outlook: index === blocks.length - 1 ? level : "tight" as const })),
    } } });
    const failOver = (apple: ReturnType<typeof apns>, during: () => Promise<unknown>) => apple.mockImplementationOnce(async () => {
      await during();
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });

    it.each(["同じ規則", "合意した時刻"])("%sが送り直されても、送信中の締切の相談を取り消さず電話を届ける", async resent => {
      const risk = urgent(180);
      const { object, values, apple, wake } = await setup(worsened([risk], "tight"));
      const view = rules({ ...active, ...worsened([risk], "short") });
      await object.setRules(view);
      failOver(apple, () => resent === "同じ規則" ? object.setRules(view) : object.setAgreed([]));
      await wake(20);
      expect(apple).toHaveBeenCalledTimes(2);
      expect(sent(values)).toEqual([[`at_risk:${date}`, 20, "ring", "accepted"]]);
    });

    it("悪化したタスクが別のタスクに替わったら、古いタスクを指したまま送り直さず、いまの計画で電話を届ける", async () => {
      const [first, second] = [urgent(180), urgent(240)];
      const short = (risk?: string) => ({ ladder: { beforeEventDeviceId: deviceId, plan: {
        date, blocks: [first, second],
        outlooks: [first, second].map(row => ({ ...due(row), outlook: row.taskId === risk ? "short" as const : "tight" as const })),
      } } });
      const { object, values, apple, wake } = await setup(short());
      await object.setRules(rules({ ...active, ...short(first.taskId) }));
      failOver(apple, () => object.setRules(rules({ ...active, ...short(second.taskId) })));
      await wake(20);
      await wake(20);
      const targets = apple.mock.calls.map(([, init]) =>
        typeof init.body === "string" ? (JSON.parse(init.body) as { taskId?: string }).taskId : null);
      expect(targets).toEqual([first.taskId, undefined]);
      expect(sent(values)).toEqual([[`at_risk:${date}`, 20, "ring", "accepted"]]);
    });

    it("別の行動を見送られたら、送信中の締切の相談は電話をやめ、1秒後に通知で届ける", async () => {
      const [other, risk] = [urgent(120), urgent(180)];
      const { object, apple, types, wake } = await setup(worsened([other, risk], "tight"));
      await object.setRules(rules({ ...active, ...worsened([other, risk], "short") }));
      failOver(apple, () => object.notStarted({ actionId: other.actionId }));
      await wake(20);
      await wake(20 + 1 / 60);
      expect(types()).toEqual(["voip", "alert"]);
    });

    it("別の行動を見送られても、8:25と8:26に重なった締切当日の行動は2件とも通知する", async () => {
      const [first, second, other] = [urgent(10), urgent(11), urgent(150)];
      const state = await setup({ ladder: { plan: { date, blocks: [first, second, other], outlooks: [first, second, other].map(due) } } });
      const { object, values, apple, wake } = state;
      failOver(apple, () => object.notStarted({ actionId: other.actionId }));
      await wake(26);
      await follow(state, 90);
      expect(sent(values)).toEqual([
        [`action:${date}:${first.actionId}`, 26 + 1 / 60, "notify", "accepted"],
        [`action:${date}:${second.actionId}`, 71 + 1 / 60, "notify", "accepted"],
      ]);
    });
  });
});

const nudge: Placed = { at: at(50), kind: "nudge", subject: { type: "action", actionId, dueAt: outlook.dueAt } };
const answered = (time: number): ContactRecord => ({
  key: String(time), at: time, kind: "checkin", mode: "ring", state: "accepted", response: "answered", callId: crypto.randomUUID(),
});

describe("電話を控える条件", () => {
  it("日をまたぐ就寝の前後と予定中は何も送らない。準備と前後5分も予定に含める", () => {
    const rules = { ...schedule, bedtimeMinutes: 1500, wakeMinutes: 420, busy: [{ start: at(150), end: at(200), prepareAt: at(120) }] };
    for (const offset of [-61, 115, 120, 130, 160, 204, 960, 1020, 1080]) {
      expect(decideRing(rules, nudge, [], [], at(offset))).toBe("skip");
    }
    for (const offset of [-60, 114, 205, 959]) expect(decideRing(rules, nudge, [], [], at(offset))).toBe("ring");
  });

  it("前回から45分空け、朝夜以外を3回まで。通知・未配信は数えない", () => {
    const calls = [answered(at(0)), answered(at(50)), answered(at(100))];
    expect(decideRing(schedule, nudge, calls.slice(0, 1), [], at(44))).toBe("notify");
    expect(decideRing(schedule, nudge, calls.slice(0, 1), [], at(45))).toBe("ring");
    expect(decideRing(schedule, nudge, calls, [], at(145))).toBe("notify");
    expect(decideRing(schedule, { at: at(150), kind: "morning" }, calls, [], at(150))).toBe("ring");
    expect(decideRing(schedule, nudge, [...calls.slice(1), { ...answered(at(120)), mode: "notify" },
      { ...answered(at(140)), state: "failed" }], [], at(150))).toBe("ring");
  });

  it("出なかった時間帯だけ通知に回し、開始と未開始も同じ帯で数える", () => {
    const calls = [1, 2, 3].map(days => ({ ...answered(start - DAY * days), response: days === 1 ? "answered" as const : undefined }));
    const starts = [0, 1, 2].map(days => ({ actionId, at: start - DAY * days, started: days !== 0 }));
    expect(responseCounts(calls, starts, at(5), schedule.timeZone)).toEqual({ answered: 1, missed: 2, started: 2, notStarted: 1 });
    expect(decideRing(schedule, nudge, calls, [], at(5))).toBe("notify");
    expect(decideRing(schedule, nudge, calls, [], at(100))).toBe("ring");
    expect(decideRing(schedule, nudge, calls, [], at(5) + DAY * 29)).toBe("ring");
  });

  it("同じ日の悪化は一度だけ。危ない状態から順調に戻ったときだけ通知にする", () => {
    const changed = (level: "ok" | "short") => ({ ...plan, outlooks: [{ ...outlook, outlook: level }] });
    const late = changed("short");
    expect(planNotice(undefined, late, start)).toBeUndefined();
    const pending = planNotice(late, late, start);
    expect(pending?.subject?.type).toBe("at_risk");
    if (!pending) throw new Error("missing risk notice");
    expect(decideRing(schedule, pending, [], [], pending.at)).toBe("ring");
    const sent = { ...answered(start), key: `at_risk:${date}` };
    expect(decideRing(schedule, pending, [sent], [], pending.at)).toBe("skip");
    expect(planNotice(plan, late, start)?.subject?.type).toBe("at_risk");
    expect(planNotice(plan, changed("ok"), start)).toBeUndefined();
    expect(planNotice({ ...late, date: "2026-12-07" }, changed("ok"), start)).toBeUndefined();
    const good = planNotice(late, changed("ok"), start);
    if (!good) throw new Error("missing plan notice");
    expect(decideRing(schedule, good, [], [], start)).toBe("notify");
  });
});

describe("計画と声かけの時刻", () => {
  it.each([
    ["normal", true, 15], ["normal", false, 20], ["proactive", true, 15], ["proactive", false, 15],
    ["gentle", true, 20], ["gentle", false, 20],
  ] as const)("%s で今日必須が %s の場合は %i 分後。同じ行動の2枠目は鳴らさない", (intensity, mustToday, wait) => {
    const blocks = [{ ...block, mustToday }, { ...block, start: at(90) }];
    const rules = { ...schedule, ladder: { intensity, plan: { ...plan, blocks } } };
    expect(placeNudges(rules, [block.start], [], start).map(call => call.at)).toEqual([at(30 + wait)]);
    expect(placeNudges(rules, [], [at(30 + wait)], start)).toEqual([]);
  });

  it("締切のない行動、余裕がある行動、見通しが不明な行動は開始時の端末通知で止める", () => {
    for (const outlooks of [[], [{ ...outlook, outlook: "ok" }], [{ ...outlook, outlook: "unknown" }], [{ ...outlook, todayMinutes: 0 }]] as const) {
      const rules = { ...schedule, ladder: { plan: { ...plan, outlooks: [...outlooks] } } };
      expect(placeNudges(rules, [block.start], [], start)).toEqual([]);
    }
  });

  it("工程が分かればその中間期限を優先する。今日が限度なら15分、余裕1日なら20分、2日なら電話しない", () => {
    const reminders = (latestDay: string, slackDays: number, level: "ok" | "tight") => {
      const blocks = [{ ...block, milestone: { latestDay, slackDays } }];
      const outlooks = [{ ...outlook, dueAt: start + 7 * DAY, outlook: level }];
      return placeNudges({ ...schedule, ladder: { plan: { ...plan, blocks, outlooks } } }, [], [], start).map(item => item.at);
    };
    expect(reminders(date, 0, "ok")).toEqual([at(45)]);
    expect(reminders("2026-12-09", 1, "ok")).toEqual([at(50)]);
    expect(reminders("2026-12-10", 2, "tight")).toEqual([]);
  });

  it("同じ計画日の締切は15分後。違う日の計画や取り消した合意では鳴らさない", () => {
    const today = { ...plan, outlooks: [{ ...outlook, dueAt: at(210), outlook: "ok" as const }] };
    const calls = (plan: LadderPlan) => placeNudges({ ...schedule, ladder: { plan } }, [], [], start);
    expect(calls(today).map(call => call.at)).toEqual([at(45)]);
    expect(calls({ ...today, date: "2026-12-07" })).toEqual([]);
    expect(calls({ ...today, blocks: [{ ...block, agreed: true }] })).toEqual([]);
  });

  it("予定の30分前。準備が早ければ準備より前に置き、60分より前には鳴らさない", () => {
    const busy = [
      { start: at(90), end: at(105) },
      { start: at(210), end: at(240), prepareAt: at(165) },
      { start: at(390), end: at(420), prepareAt: at(310) },
    ];
    const calls = planCalls({ ...schedule, busy }, start, {});
    expect(calls.map(call => call.at)).toEqual([at(60), at(159)]);
    expect(planCalls({ ...schedule, busy, ladder: undefined }, start, {})).toEqual([]);
  });
});
