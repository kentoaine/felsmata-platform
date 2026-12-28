import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { LadderPlan } from "../../../src/calls/scheduling/call-rules";
import type { CallRulesInput } from "../../../src/calls/scheduling/schedule-input";
import { fakeDb, request, userId } from "../../groups/group-request";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const at = (offset: number) => start + offset * minute;
const iso = (offset: number) => new Date(at(offset)).toISOString();
const date = "2026-12-08";
const deviceId = crypto.randomUUID();
const action = (offset: number) => ({ actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: at(offset) });
const a = action(30);
const b = action(55);
const outlook = ({ taskId }: { taskId: string }, level: LadderPlan["outlooks"][number]["outlook"] = "tight") =>
  ({ taskId, outlook: level, todayMinutes: 25, dueAt: start + DAY });
const event = (from: number, to: number) => ({ start: iso(from), end: iso(to) });

async function arrange(plan: LadderPlan, options: Partial<CallRulesInput> = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  const { object, alarmAt, values } = scheduler(await env("PLANNING"));
  const sent: [number, string][] = [];
  const ringing: string[] = [];
  const apple = apns(200).mockImplementation((_, init) => {
    const type = new Headers(init.headers).get("apns-push-type");
    if (type && type !== "background") sent.push([(Date.now() - start) / minute, type]);
    if (type === "voip" && typeof init.body === "string") {
      const push = z.object({ kind: z.string(), shortCallKind: z.string().optional() }).parse(JSON.parse(init.body));
      ringing.push(push.shortCallKind ?? push.kind);
    }
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  await object.setDevice(token, "production", "voip", deviceId);
  await object.setDevice("cd".repeat(32), "production", "push");
  const sync = (current: LadderPlan, change: Partial<CallRulesInput> = {}) =>
    object.setRules(rules({ morningMinutes: null, ...options, ...change,
      ladder: { beforeEventDeviceId: deviceId, ...options.ladder, plan: current } }));
  const focus = async (body: object) => {
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
    const rpc = "endReason" in body ? "rpc/fm_finish_focus_session" : "rpc/fm_upsert_focus_session";
    fakeDb(new Map<string, unknown>([[rpc, [{ id: crypto.randomUUID() }]], ["fm_group_task_links", []]]));
    expect((await request("POST", "/v1/focus-sessions", body, { bindings })).status).toBe(201);
    vi.stubGlobal("fetch", apple);
  };
  await sync(plan);
  const advance = async (offset: number) => {
    let next = alarmAt();
    while (next !== null && next <= at(offset)) {
      expect(next).toBeGreaterThan(Date.now());
      vi.setSystemTime(next);
      await object.alarm();
      next = alarmAt();
    }
    vi.setSystemTime(at(offset));
  };
  return { object, alarmAt, values, sent, ringing, sync, advance, focus };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("行動ごとの集中時間", () => {
  const opening = { taskId: a.taskId, nodeId: a.actionId, startedAt: iso(35), plannedMinutes: 25 };
  const second = { ...action(45), taskId: a.taskId };
  const third = { ...action(110), taskId: a.taskId };
  const blocks = [a, second, third];
  const tight = { ...outlook(a), todayMinutes: 75 };
  const plan = { date, blocks, outlooks: [tight] };
  const closing = { ...opening, endedAt: iso(45), endReason: "stopped" };
  const required = { ...plan, blocks: [a, { ...second, start: at(50), mustToday: true }, third] };
  const first = { ...a, start: at(35) };
  const must = { ...second, mustToday: true };
  const today = { ...tight, todayMinutes: 50, dueAt: at(120) };
  const dueToday = { date, blocks: [first, must], outlooks: [today] };

  it.each([
    ["normal", "voip", 75], ["normal", "alert", 75], ["gentle", "voip", 80],
  ] as const)("9:00に集中が終わると、8:45の必須行動は%sの遅れを空けて%sを一度だけ送る", async (intensity, type, time) => {
    const { focus, advance, sent } = await arrange(dueToday, { ladder: { intensity, quietDate: type === "alert" ? date : undefined } });
    await advance(35);
    await focus(opening);
    await advance(time - 1);
    expect(sent).toEqual([]);
    await advance(90);
    expect(sent).toEqual([[time, type]]);
  });

  it.each([
    [60, "未着手"], [60, "開始"], [45, "開始"], [45, "完了"], [45, "見送り"],
  ] as const)("8:00から%i分後の必須行動が9:03に%s。9:15の促しは未着手のときだけ", async (time, state) => {
    const current = { ...dueToday, blocks: [first, { ...must, start: at(time) }] };
    const { focus, advance, sent, object } = await arrange(current);
    await advance(35);
    await focus(opening);
    await advance(60);
    await focus({ ...closing, endedAt: iso(60), endReason: "timer_done" });
    await advance(63);
    if (state === "開始") await focus({ ...opening, nodeId: must.actionId, startedAt: iso(63) });
    if (state === "完了") await focus({ ...opening, nodeId: must.actionId, startedAt: iso(61), endedAt: iso(63), endReason: "action_done" });
    if (state === "見送り") await object.notStarted({ actionId: must.actionId });
    await advance(100);
    expect(sent).toEqual(state === "未着手" ? [[75, "voip"]] : []);
  });

  it("9:02から別の集中が続けば、待っていた必須行動は9:27の終了から15分後に一度だけ促す", async () => {
    const current = { ...dueToday, blocks: [first, must, { ...third, start: at(62) }] };
    const { focus, advance, sync, sent } = await arrange(current);
    await advance(35);
    await focus(opening);
    await advance(62);
    await focus({ ...opening, nodeId: third.actionId, startedAt: iso(62) });
    await advance(87);
    await sync(current);
    await advance(101);
    expect(sent).toEqual([]);
    await advance(110);
    expect(sent).toEqual([[102, "voip"]]);
  });

  it.each([59, 60, 73, 74, 75, 76])("集中で9:15まで待つと締切に間に合わない必須行動は9:00に一度だけ通知する。締切は8:00から%i分後", async due => {
    const { focus, advance, sent } = await arrange({ ...dueToday, outlooks: [{ ...today, dueAt: at(due) }] });
    await advance(35);
    await focus(opening);
    await advance(90);
    expect(sent).toEqual(due > 75 ? [[75, "voip"]] : due > 60 ? [[60, "alert"]] : []);
  });

  it.each(["着信禁止", "通知間隔", "開始", "見送り", "直前に判明", "早期終了"])(
    "集中の待ち時間内に締切が来る必須行動でも%sを反映する", async state => {
      const prior = action(10);
      const spaced = state === "通知間隔";
      const current = {
        date, blocks: spaced ? [prior, must] : [must],
        outlooks: [{ ...today, dueAt: at(63) }, outlook(prior)],
      };
      const { object, sent, focus, advance, sync, values } = await arrange(current, {
        ladder: spaced ? { quietDate: date } : {},
        avoidCalls: state === "着信禁止" ? [event(58, 61)] : [],
      });
      await advance(35);
      if (state !== "直前に判明") await focus(opening);
      await advance(45);
      if (state === "開始") await object.focusStarted(Date.now(), must.actionId, 25);
      if (state === "見送り") await object.notStarted({ actionId: must.actionId });
      if (state === "早期終了") await focus(closing);
      await advance(56);
      await sync(current);
      if (state === "直前に判明") values.set("focusStarts", [{ at: at(35), actionId: first.actionId, plannedMinutes: 25 }]);
      await advance(90);
      if (spaced) expect(sent).toEqual([[30, "alert"]]);
      else if (state === "着信禁止") expect(sent).toEqual([[61, "alert"]]);
      else if (state === "直前に判明") expect(sent).toEqual([[60, "alert"]]);
      else if (state === "早期終了") expect(sent).toEqual([[60, "voip"]]);
      else expect(sent).toEqual([]);
    });

  it("待っている間に次の集中で締切を越えると判明したら、その時点で一度だけ通知する", async () => {
    const current = { ...dueToday, outlooks: [{ ...today, dueAt: at(85) }] };
    const { object, advance, focus, sync, sent } = await arrange(current);
    await advance(35);
    await focus(opening);
    await advance(62);
    await object.focusStarted(Date.now(), crypto.randomUUID(), 25);
    await sync(current);
    await advance(80);
    await sync(current);
    await advance(100);
    expect(sent).toEqual([[62 + 1 / 60, "alert"]]);
  });

  it("締切に間に合うなら25分集中と5分休みを6回続けても11:45まで待つ", async () => {
    const { object, advance, sent } = await arrange({ ...dueToday, outlooks: [{ ...today, dueAt: at(300) }] });
    for (const time of [35, 65, 95, 125, 155, 185]) {
      await advance(time - 1);
      vi.setSystemTime(at(time));
      await object.focusStarted(Date.now(), first.actionId, 25);
      await advance(time + 25);
      await object.focusEnded(at(time), first.actionId, Date.now());
    }
    await advance(240);
    expect(sent).toEqual([[225, "voip"]]);
  });

  it.each(["action", "at_risk"])("集中の終わりに保存済みの%sも、送信前に待ち時間を見直す", async kind => {
    const blocks = kind === "action" ? [must] : [];
    const { advance, sync, values, sent, ringing } = await arrange({ date, blocks, outlooks: [today, outlook(b)] });
    await advance(40);
    if (kind === "at_risk") await sync({ date, blocks, outlooks: [today, outlook(b, "short")] });
    await advance(59);
    values.set("focusStarts", [{ at: at(35), actionId: first.actionId, plannedMinutes: 25 }]);
    await advance(90);
    expect(sent).toEqual([[kind === "action" ? 75 : 80, "voip"]]);
    expect(ringing).toEqual([kind]);
  });

  it("禁止時間の後に回した通知が集中終了と重なっても、9:15に通知のまま届ける", async () => {
    const current = { ...dueToday, blocks: [{ ...must, start: at(20) }] };
    const { advance, values, sent } = await arrange(current, { avoidCalls: [event(20, 60)] });
    await advance(35);
    values.set("focusStarts", [{ at: at(35), actionId: first.actionId, plannedMinutes: 25 }]);
    await advance(90);
    expect(sent).toEqual([[75, "alert"]]);
  });

  it("同じ行動の枠が逆順でも、最初の枠が必須なら集中終了の15分後に促す", async () => {
    const current = { ...plan, blocks: [first, { ...second, start: at(100) }, must] };
    const { advance, focus, sent } = await arrange(current);
    await advance(35);
    await focus(opening);
    await advance(120);
    expect(sent).toEqual([[75, "voip"]]);
  });

  it("9:00の集中終了後は、9:32の予定を通常どおり9:02に電話で知らせる", async () => {
    const { focus, advance, sent, ringing } = await arrange({ ...plan, blocks: [first] }, { busy: [event(92, 120)] });
    await advance(35);
    await focus(opening);
    await advance(70);
    expect(sent).toEqual([[62, "voip"]]);
    expect(ringing).toEqual(["before_event"]);
  });

  it.each(["voip", "alert"])("3行動のうち8:35から25分集中したら、8:45の行動の%sは9:20まで待つ", async type => {
    const { focus, advance, alarmAt, sent } = await arrange(plan, type === "alert" ? { ladder: { quietDate: date } } : {});
    await advance(35);
    await focus(opening);
    await advance(79);
    expect(sent).toEqual([]);
    expect(alarmAt()).toBe(at(80));
    await advance(80);
    expect(sent).toEqual([[80, type]]);
  });

  it.each([
    ["normal", "voip", 80], ["normal", "alert", 80], ["proactive", "voip", 75],
  ] as const)("8:40に別のタスクの時間が足りなくなったら、9:00の集中終了から%sの遅れを空けて%sで相談する", async (intensity, type, time) => {
    const current = { date, blocks, outlooks: [outlook(a, "ok"), outlook(b)] };
    const { focus, advance, sync, sent, ringing, alarmAt } = await arrange(current,
      { ladder: { intensity, quietDate: type === "alert" ? date : undefined } });
    await advance(35);
    await focus(opening);
    await advance(40);
    await sync({ ...current, outlooks: [outlook(a, "ok"), outlook(b, "short")] });
    await advance(time - 1);
    expect(sent).toEqual([]);
    expect(alarmAt()).toBe(at(time));
    await advance(time);
    expect(sent).toEqual([[time, type]]);
    expect(ringing).toEqual(type === "alert" ? [] : ["at_risk"]);
  });

  it("3行動の最初の集中中も9:15の予定には8:45に通知だけ出す", async () => {
    const { focus, advance, sent } = await arrange(plan, { busy: [event(75, 90)] });
    await advance(35);
    await focus(opening);
    await advance(45);
    expect(sent).toEqual([[45, "alert"]]);
  });

  it("タスク合計75分でもタイマー25分を優先し、終了15分後の促しを9:20まで待つ", async () => {
    const { focus, advance, sent } = await arrange({ ...plan, blocks: [a, b], outlooks: [tight, outlook(b)] });
    await advance(35);
    await focus(opening);
    await advance(110);
    expect(sent).toEqual([[80, "voip"]]);
  });

  it("計画の同期より先に始めた集中も、予定前の電話を通知に下げる", async () => {
    const { focus, advance, sent } = await arrange({ date, blocks: [], outlooks: [] }, { busy: [event(75, 90)] });
    await advance(35);
    await focus(opening);
    await advance(45);
    expect(sent).toEqual([[45, "alert"]]);
  });

  it.each([true, false])("分数がなければ3行動の合計やDBの既定値を集中時間に使わない。行動指定あり %s", async explicit => {
    const { focus, advance, sent } = await arrange(plan);
    await advance(35);
    await focus({ taskId: a.taskId, startedAt: iso(35), completed: false, stepId: explicit ? a.actionId : undefined });
    await advance(70);
    expect(sent).toEqual([[65, "voip"]]);
  });

  it.each(["時刻のみ", "行動付き"])("保存済みの分数がない開始を読み、従来どおりに予定前の声かけを決める。%s", async kind => {
    const single = { date, blocks: [a], outlooks: [outlook(a)] };
    const { values, advance, sync, sent } = await arrange(single, { busy: [event(75, 90)] });
    await advance(35);
    values.set("focusStarts", [kind === "時刻のみ" ? at(35) : { at: at(35), actionId: a.actionId }]);
    await sync(single);
    await advance(45);
    expect(sent).toEqual([[45, kind === "時刻のみ" ? "voip" : "alert"]]);
  });

  it.each(["stopped", "abandoned", "timer_done", "action_done"])(
    "8:45に%sで終了したら8:50の必須行動だけを15分後に促す", async endReason => {
      const { focus, advance, sent, ringing } = await arrange(required);
      await advance(35);
      await focus(opening);
      await advance(45);
      await focus({ ...closing, endReason });
      await advance(70);
      expect(sent).toEqual([[65, "voip"]]);
      expect(ringing).toEqual(["action"]);
    });

  it.each(["終了だけ", "終了のあとに開始", "開始の再送", "終了の再送"])(
    "%sでも完了した行動は促さず、9:05に次の行動だけを促す", async order => {
      const { focus, advance, sent, sync } = await arrange(required);
      const done = { ...closing, endReason: "action_done", endedAt: iso(38) };
      await advance(35);
      if (order === "開始の再送" || order === "終了の再送") await focus(opening);
      await advance(38);
      await focus(done);
      if (order === "終了の再送") await focus(done);
      if (order === "終了のあとに開始" || order === "開始の再送") await focus(opening);
      await sync(required);
      await advance(65);
      expect(sent).toEqual([[65, "voip"]]);
    });

  it("8:40に悪化した締切の相談は、集中を早く終えた8:45から20分待つ", async () => {
    const current = { date, blocks, outlooks: [outlook(a, "ok"), outlook(b)] };
    const { focus, advance, sync, sent, ringing } = await arrange(current);
    await advance(35);
    await focus(opening);
    await advance(40);
    await sync({ ...current, outlooks: [outlook(a, "ok"), outlook(b, "short")] });
    await advance(45);
    await focus(closing);
    await advance(70);
    expect(sent).toEqual([[65, "voip"]]);
    expect(ringing).toEqual(["at_risk"]);
  });

  it("9:05の促しを待たせていた集中が9:07に終われば、9:22に促す", async () => {
    const { focus, advance, sent } = await arrange(required);
    await advance(35);
    await focus({ ...opening, plannedMinutes: 35 });
    await advance(67);
    await focus({ ...closing, endedAt: iso(67) });
    await advance(85);
    expect(sent).toEqual([[82, "voip"]]);
  });

  describe.each(["action", "at_risk"])("終了の報告を待っている%s", kind => {
    it.each([66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76])(
      "8:45の終了が8:00から%i分後に届いたら、未配信の時だけ次のアラームで届ける", async arrival => {
        const previous = kind === "action" ? required : { date, blocks: [], outlooks: [outlook(b)] };
        const current = kind === "action" ? required : { ...previous, outlooks: [outlook(b, "short")] };
        const { focus, advance, sent, ringing, sync } = await arrange(previous);
        await advance(35);
        await focus(opening);
        await advance(40);
        await sync(current);
        await advance(arrival - 1);
        vi.setSystemTime(at(arrival));
        await focus(closing);
        await focus(closing);
        await sync(current);
        await advance(90);
        await sync(current);
        await advance(105);
        const time = kind === "action" && arrival > 75 ? 75 : arrival + 1 / 60;
        expect(sent).toEqual([[time, "voip"]]);
        expect(ringing).toEqual([kind]);
      });
  });

  it.each([
    ["次の集中", [[107, "voip"]]], ["着信禁止", [[80, "alert"]]], ["通知間隔", [[30, "alert"], [75, "alert"]]],
    ["開始済み", []], ["見送り", []],
  ] as const)("9:08に届いた終了で促しを戻すときも%sを守る", async (state, expected) => {
    const prior = action(10);
    const current = state === "通知間隔" ? { ...required, blocks: [prior, ...required.blocks], outlooks: [outlook(prior), tight] } : required;
    const { object, focus, advance, sent } = await arrange(current, {
      avoidCalls: state === "着信禁止" ? [event(66, 80)] : [],
      ladder: state === "通知間隔" ? { quietDate: date } : {},
    });
    await advance(35);
    await focus(opening);
    await advance(67);
    if (state === "次の集中") await object.focusStarted(Date.now(), crypto.randomUUID(), 25);
    if (state === "開始済み") await object.focusStarted(Date.now(), second.actionId, 25);
    if (state === "見送り") await object.notStarted({ actionId: second.actionId });
    await advance(68);
    await focus(closing);
    await advance(110);
    expect(sent).toEqual(expected);
  });

  it("締切前の通知が済んだら、早い終了が後で届いても電話を重ねない", async () => {
    const { focus, advance, sent } = await arrange({ ...dueToday, outlooks: [{ ...today, dueAt: at(69) }] });
    await advance(35);
    await focus(opening);
    await advance(68);
    await focus({ ...closing, endedAt: iso(53) });
    await advance(75);
    expect(sent).toEqual([[60, "alert"]]);
  });

  it.each([53, 54, 55, 57, 59])("9:09の締切には、8:%iに集中を終えて15分待っても間に合う場合だけ促す", async end => {
    const { focus, advance, sent } = await arrange({
      date, blocks: [{ ...a, start: at(35) }, { ...second, start: at(50) }], outlooks: [{ ...tight, dueAt: at(69) }],
    });
    await advance(35);
    await focus(opening);
    await advance(end);
    await focus({ ...closing, endedAt: iso(end) });
    await advance(75);
    expect(sent).toEqual(end === 53 ? [[68, "voip"]] : []);
  });

  it("終了しても前の電話から45分未満なら通知にする", async () => {
    const { object, focus, advance, sent } = await arrange(required, { morningMinutes: 505 });
    await object.setQuestion(start + DAY, start);
    await advance(25);
    await object.answered("morning");
    await advance(35);
    await focus(opening);
    await advance(45);
    await focus(closing);
    await advance(65);
    expect(sent).toEqual([[25, "voip"], [65, "alert"]]);
  });

  it("短い電話に3回答えた日の集中終了後は、45分以上空いていても通知にする", async () => {
    const prior = [10, 70, 130].map(action);
    const later = [{ ...a, start: at(210) }, { ...second, start: at(230), mustToday: true }];
    const { focus, advance, sent, object } = await arrange({
      date, blocks: [...prior, ...later], outlooks: [...prior.map(row => outlook(row)), tight],
    });
    for (const time of [30, 90, 150]) {
      await advance(time);
      await object.answered("nudge");
    }
    await advance(215);
    await focus({ ...opening, startedAt: iso(215) });
    await advance(225);
    await focus({ ...closing, startedAt: iso(215), endedAt: iso(225) });
    await advance(245);
    expect(sent).toEqual([[30, "voip"], [90, "voip"], [150, "voip"], [245, "alert"]]);
  });

  it("9:05の促しが禁止時間に戻れば、禁止が終わる9:15に一度だけ通知する", async () => {
    const { focus, advance, sent } = await arrange(required, { avoidCalls: [event(60, 75)] });
    await advance(35);
    await focus(opening);
    await advance(45);
    await focus(closing);
    await advance(80);
    expect(sent).toEqual([[75, "alert"]]);
  });

  it.each([true, false])("計画から消えた行動の代わりに隣の行動を開始済みにしない。開始の受信あり %s", async started => {
    const { focus, advance, sent } = await arrange({ ...plan, blocks: [second, third] });
    await advance(35);
    if (started) await focus(opening);
    await advance(38);
    await focus({ ...closing, endedAt: iso(38), endReason: "action_done" });
    await advance(65);
    expect(sent).toEqual([[65, "voip"]]);
  });

  it("同じ開始時刻でも別の行動の完了を見落とさない", async () => {
    const { focus, advance, sent } = await arrange(required);
    await advance(35);
    await focus(opening);
    await advance(38);
    await focus({ ...closing, nodeId: second.actionId, endReason: "action_done", endedAt: iso(38) });
    await advance(45);
    await focus(closing);
    await advance(65);
    expect(sent).toEqual([]);
  });

  it("旧形式で開始時に省いた行動を終了時に指定しても、同じ集中を閉じる", async () => {
    const { focus, advance, sent } = await arrange(required);
    await advance(35);
    await focus({ taskId: a.taskId, startedAt: iso(35), plannedMinutes: 25, completed: false });
    await advance(45);
    await focus({ taskId: a.taskId, stepId: a.actionId, startedAt: iso(35), endedAt: iso(45), completed: true });
    await advance(65);
    expect(sent).toEqual([[65, "voip"]]);
  });

  it("終了が促しの時刻と重なって再送されても、待っていた電話を消さない", async () => {
    const { focus, advance, sent } = await arrange(required);
    await advance(35);
    await focus({ ...opening, plannedMinutes: 35 });
    await advance(65);
    const done = { ...closing, endedAt: iso(65) };
    await focus(done);
    await focus(done);
    await advance(85);
    expect(sent).toEqual([[80, "voip"]]);
  });

  it("分数なしで推定した集中も旧形式の終了で閉じ、予定前の電話に戻す", async () => {
    const { focus, advance, sent } = await arrange({ date, blocks: [a], outlooks: [outlook(a)] }, { busy: [event(75, 90)] });
    const input = { taskId: a.taskId, stepId: a.actionId, startedAt: iso(35), completed: false };
    await advance(35);
    await focus(input);
    await advance(40);
    await focus({ ...input, endedAt: iso(40) });
    await advance(50);
    expect(sent).toEqual([[45, "voip"]]);
  });

  it.each(["同じ行動の別の開始", "同じ時刻の別の行動"])("終了しても%sの集中が続けば促さない", async other => {
    const { focus, advance, sent } = await arrange(required);
    await advance(35);
    await focus(opening);
    if (other === "同じ行動の別の開始") {
      await advance(40);
      await focus({ ...opening, startedAt: iso(40) });
    } else {
      await focus({ ...opening, nodeId: third.actionId, plannedMinutes: 30 });
    }
    await advance(45);
    await focus(closing);
    await advance(80);
    expect(sent).toEqual([[80, "voip"]]);
  });

  it("一時停止で9:20に終わった記録が後から届いても、9:15の配信を繰り返さない", async () => {
    const { focus, advance, sent, sync } = await arrange(required);
    await advance(35);
    await focus(opening);
    await advance(80);
    expect(sent).toEqual([[75, "voip"]]);
    await focus({ ...closing, endReason: "timer_done", endedAt: iso(80), pausedSeconds: 1200 });
    await sync(required);
    await advance(100);
    expect(sent).toEqual([[75, "voip"]]);
  });

  it.each([true, false])("はしご未申告なら終了は合意時刻の電話に影響しない。開始の受信あり %s", async started => {
    const { object, focus, advance, sent } = await arrange(plan);
    await object.setRules(rules({ morningMinutes: null }));
    await object.setQuestion(start + DAY, start);
    await object.setAgreed([at(50)]);
    await advance(35);
    if (started) await focus(opening);
    await advance(45);
    await focus(closing);
    await object.setAgreed([at(50)]);
    await advance(70);
    expect(sent).toEqual(started ? [] : [[65, "voip"]]);
  });
});

describe("集中と見送り", () => {
  it("8:31 に見送った行動が計画から外れて締切が危なくなっても、20分後の通知だけにする", async () => {
    const { object, sync, sent, advance } = await arrange({ date, blocks: [a], outlooks: [outlook(a)] });
    await advance(31);
    expect(await object.notStarted({ actionId: a.actionId })).toBe("keep");
    await sync({ date, blocks: [], outlooks: [outlook(a, "short")] });
    await advance(50);
    expect(sent).toEqual([]);
    await advance(100);
    expect(sent).toEqual([[51, "alert"]]);
  });

  it.each([30, 31])("8:%iに見送ったら、8:50の別のタスクの悪化は通知にする", async declined => {
    const plan = { date, blocks: [a], outlooks: [outlook(a), outlook(b)] };
    const { object, sync, sent, advance } = await arrange(plan);
    await advance(30);
    await sync({ ...plan, outlooks: [outlook(a), outlook(b, "short")] });
    await advance(declined);
    await object.notStarted({ actionId: a.actionId });
    await advance(60);
    expect(sent).toEqual([[50, "alert"]]);
  });

  it.each([
    [20.1, false, "alert"], [44, false, "alert"], [45, false, "voip"], [60, true, "alert"],
  ] as const)("見送りから%s分で締切を相談する。同じタスク %s なら %s", async (delay, same, type) => {
    const plan = { date, blocks: [a], outlooks: [outlook(a), outlook(b)] };
    const { object, sync, sent, advance } = await arrange(plan);
    await advance(31);
    await object.notStarted({ actionId: a.actionId });
    await advance(31 + delay - 20);
    const risk = { date, blocks: [], outlooks: [outlook(same ? a : b, "short")] };
    await sync(risk);
    await sync(risk);
    await advance(31 + delay - 1);
    await object.notStarted({ actionId: a.actionId, reason: "too_big" });
    await advance(120);
    expect(sent).toEqual([[31 + delay, type]]);
  });

  it.each(["朝", "予定前", "必須行動"])("見送りから30分後の別件の%sは通知にする", async kind => {
    const must = { ...b, start: at(45), mustToday: true };
    const plan = { date, blocks: kind === "必須行動" ? [a, must] : [a], outlooks: [outlook(a), outlook(b)] };
    const { object, sent, sync, advance } = await arrange(plan, {
      morningMinutes: kind === "朝" ? 540 : null,
      busy: kind === "予定前" ? [event(90, 110)] : [],
    });
    await object.setQuestion(start + DAY, start);
    await advance(30);
    await object.notStarted({ actionId: a.actionId });
    await sync(plan);
    await advance(100);
    expect(sent).toEqual([[60, "alert"]]);
  });

  it("見送り後に旧端末から同期しても45分間は電話にしない", async () => {
    const { object, advance, sent } = await arrange({ date, blocks: [a], outlooks: [outlook(a)] });
    await advance(31);
    await object.notStarted({ actionId: a.actionId });
    await object.setQuestion(start + DAY, Date.now());
    await object.setRules(rules({ morningMinutes: null, checkinAfter: [iso(50)] }));
    await advance(80);
    expect(sent).toEqual([[60, "alert"]]);
  });

  it("8:35 に始めた25分の集中は再同期で行動が消えても続き、別の締切の相談は9:20に判定する", async () => {
    const plan = { date, blocks: [a], outlooks: [outlook(a), outlook(b)] };
    const { object, sync, sent, advance, alarmAt } = await arrange(plan);
    await advance(35);
    await object.focusStarted(Date.now(), a.actionId);
    await advance(40);
    await sync({ date, blocks: [], outlooks: [outlook(b, "short")] });
    await advance(79);
    expect(sent).toEqual([]);
    expect(alarmAt()).toBe(at(80));
    await advance(80);
    expect(sent).toEqual([[80, "voip"]]);
  });

  it.each(["継続", "開始済み", "期限切れ"] as const)("8:44 に集中を始めると別の行動は9:15に鳴らさず、9:29に再判定する。%s", async state => {
    const dueAt = state === "期限切れ" ? at(78) : start + DAY;
    const plan = { date, blocks: [a, b], outlooks: [outlook(a, "ok"), { ...outlook(b), dueAt }] };
    const { object, sync, sent, advance } = await arrange(plan);
    await advance(44);
    await object.focusStarted(Date.now(), a.actionId);
    await advance(75);
    expect(sent).toEqual([]);
    if (state === "開始済み") await object.focusStarted(Date.now(), b.actionId);
    await sync(plan);
    await advance(90);
    expect(sent).toEqual(state === "継続" ? [[89, "voip"]] : []);
  });

  it("集中の間も朝の電話は残し、予定の30分前は通知に下げる", async () => {
    const { object, sent, advance } = await arrange({ date, blocks: [a], outlooks: [outlook(a)] },
      { morningMinutes: 535, busy: [event(75, 90)] });
    await object.setQuestion(start + DAY, start);
    await advance(35);
    await object.focusStarted(Date.now(), a.actionId);
    await advance(60);
    expect(sent).toEqual([[45, "alert"], [55, "voip"]]);
  });

  it.each(["合計だけ", "分数なし", "行動の指定なし"])("予定分数を行動に結び付けられない場合は集中を推定しない。%s", async kind => {
    const blocks = kind === "合計だけ" ? [a, { ...b, taskId: a.taskId }] : [a];
    const outlooks = kind === "分数なし" ? [] : [outlook(a)];
    const { object, sent, advance } = await arrange({ date, blocks, outlooks }, { busy: [event(75, 90)] });
    await advance(35);
    await object.focusStarted(Date.now(), kind === "行動の指定なし" ? undefined : a.actionId);
    await advance(50);
    expect(sent).toEqual([[45, "voip"]]);
  });

  it("積極的では通常の開始の促しと同じ15分後に悪化を知らせる", async () => {
    const { sync, sent, advance } = await arrange({ date, blocks: [], outlooks: [outlook(b)] },
      { ladder: { intensity: "proactive" } });
    await sync({ date, blocks: [], outlooks: [outlook(b, "short")] });
    await advance(20);
    expect(sent).toEqual([[15, "voip"]]);
  });
});

describe("日付をまたぐ声かけ", () => {
  const evening = { morningMinutes: null, eveningMinutes: 1470, bedtimeMinutes: 1620 };
  const empty = { date, blocks: [], outlooks: [] };

  it.each([
    ["前夜に端末", 840, date], ["午前0時に端末", 960, "2026-12-09"],
    ["前夜に通話", 840, undefined], ["午前0時に通話", 960, undefined],
  ] as const)("%sで静かにしたら0:30の夜の電話は通知だけ", async (_, offset, quietDate) => {
    const { object, sent, advance } = await arrange(empty, evening);
    await object.setQuestion(start + DAY, start);
    await advance(offset);
    if (quietDate) await object.setRules(rules({ ...evening, ladder: { quietDate } }));
    else await object.quietFromCall(crypto.randomUUID(), Date.now());
    await advance(1000);
    expect(sent).toEqual([[990, "alert"]]);
  });

  it("0:30 に端末で指定した暦日の朝も静かにする", async () => {
    const { object, sent, advance } = await arrange(empty);
    await advance(990);
    await object.setQuestion(start + DAY * 2, Date.now());
    await object.setRules(rules({ morningMinutes: 505, ladder: { quietDate: "2026-12-09" } }));
    await advance(1440 + 25);
    expect(sent).toEqual([[1465, "alert"]]);
  });

  it.each(["出ない", "応答して上限"] as const)("控えめで22:40に一度鳴ったら、0時を過ぎても通知だけ。%s", async response => {
    const blocks = [860, 910, 970, 1030].map(action);
    const { object, sent, advance } = await arrange({ date, blocks, outlooks: blocks.map(row => outlook(row)) },
      { bedtimeMinutes: 1620, ladder: { intensity: "gentle" } });
    await advance(880);
    if (response === "応答して上限") await object.answered("nudge");
    await advance(1050);
    expect(sent).toEqual([[880, "voip"], [930, "alert"], [990, "alert"], [1050, "alert"]]);
  });

  it("通常の強さでも22:40の不在を翌0:30まで引き継ぐ", async () => {
    const blocks = [860, 970].map(action);
    const { sent, advance } = await arrange({ date, blocks, outlooks: blocks.map(row => outlook(row)) },
      { bedtimeMinutes: 1620 });
    await advance(990);
    expect(sent).toEqual([[880, "voip"], [990, "alert"]]);
  });
});

const planFor = (blocks: LadderPlan["blocks"]) => ({ date, blocks, outlooks: blocks.map(row => outlook(row)) });

describe("通知の頻度", () => {
  const quiet = { ladder: { quietDate: date } };

  it("8件の行動と6件の予定に反応しない日は最初の電話と、45分以上離した通知3件にとどめる", async () => {
    const busy = [30, 120, 180, 270, 360, 450].map(time => event(time + 30, time + 35));
    const blocks = [30, 90, 180, 240, 330, 390, 480, 540].map(action);
    const { sent, advance } = await arrange(planFor(blocks), { busy });
    await advance(600);
    expect(sent).toEqual([[30, "voip"], [50, "alert"], [110, "alert"], [180, "alert"]]);
    expect(sent.filter(([, type]) => type === "alert")).toHaveLength(3);
  });

  it("VoIP の登録がない端末も通知間隔を守り、44分後は出さず45分後は出す", async () => {
    const { object, sent, advance } = await arrange(planFor([10, 54, 55].map(action)));
    await object.removeDevice(token);
    await advance(80);
    expect(sent).toEqual([[30, "alert"], [75, "alert"]]);
  });

  it.each([
    ["開始", [121, 210, 255]], ["見送り", [120, 165, 210]],
  ] as const)("通知2件の後に%sがあれば、その後の3件まで知らせる", async (reaction, times) => {
    const second = action(55);
    const { object, sent, advance } = await arrange(planFor([action(10), second, ...[100, 145, 190, 235, 280].map(action)]), quiet);
    await advance(76);
    if (reaction === "開始") await object.focusStarted(Date.now(), second.actionId);
    else await object.notStarted({ actionId: second.actionId });
    await advance(310);
    expect(sent).toEqual([30, 75, ...times].map(time => [time, "alert"]));
  });

  it("通知2件の後に朝の電話に応答したら、次の3件まで予定の前に知らせる", async () => {
    const busy = [20, 80, 140, 200, 260, 320].map(time => ({ ...event(time + 30, time + 35), coveredInMorning: true }));
    const { object, sent, advance } = await arrange(planFor([]), { busy, morningMinutes: 575 });
    await object.setQuestion(start + DAY, start);
    await advance(95);
    await object.answered("morning");
    await advance(330);
    expect(sent).toEqual([[20, "alert"], [80, "alert"], [95, "voip"], [140, "alert"], [200, "alert"], [260, "alert"]]);
  });

  it("必須の行動と締切の悪化は無反応が続いても通知間隔を守って届く", async () => {
    const must = (time: number) => ({ ...action(time), mustToday: true });
    const plan = planFor([...[10, 55, 100, 145].map(action), must(155), must(175), must(200)]);
    const { sent, sync, advance } = await arrange(plan, quiet);
    await advance(240);
    await sync({ ...plan, outlooks: plan.outlooks.map(row => ({ ...row, outlook: "short" })) });
    await advance(320);
    expect(sent).toEqual([30, 75, 120, 170, 215, 260, 305].map(time => [time, "alert"]));
  });

  it.each([95, 96, 97, 98])("9:35の判定前に8:00から%i分後の再同期が先に届いても、有効な必須行動を9:55へ送る", async time => {
    const must = { ...action(80), mustToday: true };
    const plan = planFor([action(50), must]);
    const { advance, sent, sync } = await arrange(plan, quiet);
    await advance(94);
    vi.setSystemTime(at(time));
    await sync(plan);
    await sync(plan);
    await advance(140);
    expect(sent).toEqual(time <= 97 ? [[70, "alert"], [115, "alert"]] : [[70, "alert"]]);
  });

  it.each(["取り消し", "開始", "見送り"])("9:35の必須行動の再同期と同時に%sなら、9:55に通知を残さない", async change => {
    const must = { ...action(80), mustToday: true };
    const plan = planFor([action(50), must]);
    const { advance, sent, sync, object } = await arrange(plan, quiet);
    await advance(94);
    vi.setSystemTime(at(95));
    await sync(plan);
    if (change === "取り消し") await sync(planFor([]));
    if (change === "開始") await object.focusStarted(Date.now(), must.actionId, 25);
    if (change === "見送り") await object.notStarted({ actionId: must.actionId });
    await advance(140);
    expect(sent).toEqual([[70, "alert"]]);
  });

  it.each(["未着手", "着信禁止", "開始", "完了", "見送り", "取り消し", "締切"])(
    "9:10の通知で9:35の必須行動を消さず、9:55に置き直す。%s", async state => {
      const must = { ...action(80), mustToday: true };
      const plan = planFor([action(50), must]);
      const options = { morningMinutes: 505, avoidCalls: state === "着信禁止" ? [event(115, 140)] : [] };
      const { object, advance, sent, sync } = await arrange(plan, options);
      await object.setQuestion(start + DAY, start);
      await advance(96);
      expect(sent).toEqual([[25, "voip"], [70, "alert"]]);
      if (state === "開始") await object.focusStarted(Date.now(), must.actionId, 25);
      if (state === "見送り") await object.notStarted({ actionId: must.actionId });
      if (state === "取り消し") plan.blocks = plan.blocks.filter(row => row.actionId !== must.actionId);
      const row = plan.outlooks.find(item => item.taskId === must.taskId);
      if (!row) throw new Error("missing_outlook");
      if (state === "完了") row.todayMinutes = 0;
      if (state === "締切") row.dueAt = at(115);
      await sync(plan);
      await advance(114);
      expect(sent).toHaveLength(2);
      await advance(840);
      const remaining = state === "着信禁止" ? [[140, "alert"]] : state === "未着手" ? [[115, "alert"]] : [];
      expect(sent.slice(2)).toEqual(remaining);
    });

  it.each(["不足", "回復", "締切", "開始"])("間隔で待つ締切の相談は9:55にも必要な場合だけ一度通知する。%s", async state => {
    const first = action(50);
    const task = action(210);
    const plan = planFor([first, task]);
    const { object, advance, sent, sync } = await arrange(plan, quiet);
    await advance(75);
    const risk = { ...outlook(task, "short"), dueAt: state === "締切" ? at(115) : at(300) };
    const short = { ...plan, outlooks: [outlook(first), risk] };
    await sync(short);
    await advance(96);
    if (state === "開始") await object.focusStarted(Date.now(), task.actionId, 10);
    await sync(state === "回復" ? plan : short);
    await advance(114);
    expect(sent).toEqual([[70, "alert"]]);
    await advance(150);
    expect(sent.slice(1)).toEqual(state === "不足" ? [[115, "alert"]] : []);
  });

  it("間隔を待つ間に別のタスクも悪化したら、最初のタスクの集中が終わって20分後の10:06に一度通知する", async () => {
    const [first, task, other] = [action(50), action(210), action(220)];
    const plan = planFor([first, task, other]);
    const { object, advance, sent, sync } = await arrange(plan, quiet);
    await advance(75);
    const short = (rows: typeof task[]) => ({ ...plan, outlooks: plan.outlooks.map(row =>
      rows.some(item => item.taskId === row.taskId) ? { ...row, outlook: "short" as const, dueAt: at(300) } : row) });
    await sync(short([task]));
    await advance(96);
    await sync(short([task, other]));
    await object.focusStarted(Date.now(), task.actionId, 10);
    await advance(150);
    expect(sent).toEqual([[70, "alert"], [126, "alert"]]);
  });

  it("集中明けの必須行動3件は枠の開始順に9:35、10:20、11:05に一度ずつ届ける", async () => {
    const blocks = [40, 50, 60].map(time => ({ ...action(time), mustToday: true }));
    const plan = planFor([...blocks].reverse());
    const { object, advance, sent, sync, values } = await arrange(plan);
    await advance(30);
    await object.focusStarted(Date.now(), crypto.randomUUID(), 50);
    await advance(100);
    await sync(plan);
    await advance(840);
    expect(sent).toEqual([[95, "voip"], [140, "alert"], [185, "alert"]]);
    expect(values.get("contacts")).toMatchObject(blocks.map(row => ({ key: `action:${date}:${row.actionId}`, state: "accepted" })));
  });

  it("締切の相談が先に待っていたら、同じ時刻に置き直した必須行動より先に知らせる", async () => {
    const first = action(10);
    const must = { ...action(45), mustToday: true };
    const plan = planFor([first, must]);
    const { advance, sync, sent, values } = await arrange(plan, quiet);
    await advance(35);
    await sync({ ...plan, outlooks: [...plan.outlooks, outlook(b, "short")] });
    await advance(150);
    expect(sent).toEqual([[30, "alert"], [75, "alert"], [120, "alert"]]);
    expect(values.get("contacts")).toMatchObject([
      { key: `action:${date}:${first.actionId}` }, { key: `at_risk:${date}` }, { key: `action:${date}:${must.actionId}` },
    ]);
  });

  it.each([[35, 31], [36, 30]] as const)("アラームが1分遅れて通常行動も重なったら、8:%i開始の必須行動を間隔の後に残す", async (offset, normal) => {
    const must = { ...action(offset), mustToday: true };
    const { object, sent, advance } = await arrange(planFor([action(10), action(normal), must]), quiet);
    await advance(49);
    vi.setSystemTime(at(51));
    await object.alarm();
    await advance(140);
    expect(sent).toEqual([[30, "alert"], [75, "alert"]]);
  });

  it("45分後にその日の声かけ時間が終わっていれば翌日に持ち越さない", async () => {
    const { sent, advance } = await arrange(planFor([action(850), { ...action(875), mustToday: true }]), quiet);
    await advance(1440);
    expect(sent).toEqual([[870, "alert"]]);
  });

  it("順調な朝は8:00に通知を足さず、8:25の電話だけにする", async () => {
    const { object, sent, advance } = await arrange({ date, blocks: [], outlooks: [outlook(a, "ok")] }, { morningMinutes: 505 });
    await object.setQuestion(start + DAY, start);
    await advance(25);
    expect(sent).toEqual([[25, "voip"]]);
  });

  it("同じ計画日に不足から順調に戻ったときに限り、一度だけ通知する", async () => {
    const view = (level: "short" | "ok" | "tight") => ({ date, blocks: [], outlooks: [outlook(a, level)] });
    const { sent, advance, sync } = await arrange(view("tight"));
    await sync(view("ok"));
    await advance(1);
    expect(sent).toEqual([]);
    for (const offset of [2, 4]) {
      await advance(offset);
      await sync(view("short"));
      await sync(view("ok"));
      await advance(offset + 1);
    }
    expect(sent).toEqual([[2 + 1 / 60, "alert"]]);
  });
});

describe("重なった用件と電話の残り回数", () => {
  const classes = [60, 150, 240].map(time => event(time, time + 45));
  const must = { ...action(320), mustToday: true };

  it("授業が3つあっても、最後の電話を13:35の必須行動に残す", async () => {
    const { object, sent, advance, ringing } = await arrange({ date, blocks: [must], outlooks: [{ ...outlook(must), dueAt: at(500) }] },
      { busy: classes });
    for (const time of [30, 120, 210]) {
      await advance(time);
      await object.answered("checkin");
    }
    await advance(340);
    expect(sent).toEqual([[30, "voip"], [120, "voip"], [210, "alert"], [335, "voip"]]);
    expect(ringing).toEqual(["before_event", "before_event", "action"]);
  });

  it.each(["なし", "開始済み", "見送り"])("必須の促しが不要なら予定前の最後の電話を残す。%s", async why => {
    const { object, sent, advance } = await arrange(planFor(why === "なし" ? [] : [must]), { busy: classes });
    if (why === "開始済み") await object.focusStarted(start, must.actionId);
    if (why === "見送り") await object.notStarted({ actionId: must.actionId });
    for (const time of [30, 120, 210]) {
      await advance(time);
      await object.answered("checkin");
    }
    await advance(340);
    expect(sent).toEqual([[30, why === "見送り" ? "alert" : "voip"], [120, "voip"], [210, "voip"]]);
  });

  const urgent = { ...a, start: at(20), mustToday: true };
  const busy = [event(65, 80)];
  it.each([
    { pair: "必須と予定前", winner: "action", blocks: [urgent], busy },
    { pair: "必須と悪化", winner: "action", blocks: [urgent], risk: true, notice: 80 },
    { pair: "悪化と朝", winner: "at_risk", morningMinutes: 515, risk: true, notice: 80 },
    { pair: "朝と予定前", winner: "morning", morningMinutes: 515, busy },
    { pair: "予定前と通常", winner: "before_event", blocks: [action(15)], busy, notice: 85 },
  ])("8:35 に $pair が重なったら $winner だけ鳴らし、間隔の後も有効な用件を通知", async ({ winner, blocks = [], risk, notice, ...options }) => {
    const plan = planFor(blocks);
    if (risk) plan.outlooks.push(outlook(b));
    const { object, sent, ringing, sync, advance } = await arrange(plan, options);
    await object.setQuestion(start + DAY, start);
    await advance(15);
    if (risk) {
      await sync({ ...plan, outlooks: plan.outlooks.map(row => row.taskId === b.taskId ? outlook(b, "short") : row) });
    }
    await advance(150);
    await object.alarm();
    expect(ringing).toEqual([winner]);
    expect(sent).toEqual(notice ? [[35, "voip"], [notice, "alert"]] : [[35, "voip"]]);
  });
});

describe("鳴らせない時間の後の声かけ", () => {
  const tight = { date, blocks: [], outlooks: [outlook(b)] };
  const short = { ...tight, outlooks: [outlook(b, "short")] };
  const meeting = { busy: [event(35, 120)] };

  it("8:35〜10:00 の会議中に9:00に悪化したら、10:05に一度だけ知らせる", async () => {
    const { sent, ringing, advance, sync } = await arrange(tight);
    await advance(35);
    await sync(tight, meeting);
    await advance(60);
    await sync(short, meeting);
    await advance(124);
    expect(sent).toEqual([]);
    for (const offset of [130, 200, 300]) {
      await advance(offset);
      await sync(short);
    }
    await advance(330);
    expect(sent).toEqual([[125, "voip"]]);
    expect(ringing).toEqual(["at_risk"]);
  });

  it("配信記録のない同じ日の不足は同期で拾い、次の同期があっても最初の予約を守る", async () => {
    const { sent, advance, sync } = await arrange(short);
    for (const time of [10, 15, 25, 90]) {
      await advance(time);
      await sync(short);
    }
    await advance(120);
    expect(sent).toEqual([[30, "voip"]]);
  });

  it("準備中から予定と着信禁止が続いても、禁止の終わりで静かな日の規則を再判定する", async () => {
    const { object, sent, advance, sync } = await arrange(tight);
    const limits = { busy: [{ ...event(100, 120), prepareAt: iso(60) }], avoidCalls: [event(122, 135)] };
    await advance(55);
    await sync(short, limits);
    await advance(80);
    await sync(short, limits);
    await object.quietFromCall(crypto.randomUUID(), Date.now());
    await advance(150);
    expect(sent).toEqual([[135, "alert"]]);
  });

  it("会議中に不足が解消すれば、その後に締切の相談をしない", async () => {
    const { sent, advance, sync } = await arrange(tight);
    await advance(60);
    await sync(short, meeting);
    await advance(90);
    await sync(tight, meeting);
    await advance(150);
    expect(sent).toEqual([]);
  });

  it.each(["会議", "着信禁止", "開始済み", "期限切れ", "取り消し"] as const)(
    "8:50 に鳴らせなかった行動は時間帯の後に意味があれば一度だけ通知する。%s", async kind => {
      const plan = planFor([a]);
      const { object, sent, advance, sync } = await arrange(plan);
      await advance(30);
      const limits = kind === "着信禁止" ? { avoidCalls: [event(35, 60)] } : { busy: [event(35, 60)] };
      await sync(plan, limits);
      await advance(55);
      expect(sent).toEqual([]);
      if (kind === "開始済み") await object.focusStarted(Date.now(), a.actionId);
      const blocks = kind === "取り消し" ? [] : [a];
      const outlooks = kind === "期限切れ" ? [{ ...outlook(a), dueAt: at(60) }] : plan.outlooks;
      await sync({ date, blocks, outlooks }, limits);
      await advance(60);
      await sync({ date, blocks, outlooks });
      await advance(120);
      expect(sent).toEqual(kind === "会議" ? [[65, "alert"]] : kind === "着信禁止" ? [[60, "alert"]] : []);
    });

  it("起床前の不足は起床時に知らせる", async () => {
    const { sent, advance, sync } = await arrange(tight, { wakeMinutesByWeekday: Array<number>(7).fill(540) });
    await sync(short);
    await advance(90);
    expect(sent).toEqual([[60, "voip"]]);
  });

  it("就寝後の不足は次の計画日に持ち越さない", async () => {
    const { sent, advance, sync } = await arrange(tight);
    await advance(950);
    await sync(short);
    await advance(1440);
    expect(sent).toEqual([]);
  });
});

describe("中間期限とタスク全体の見通し", () => {
  it.each([
    ["short", 2], ["short", 5], ["overdue", 2], ["overdue", 5],
  ] as const)("タスクが %s なら中間期限に %i 日の余裕があっても、8:30の行動を8:50に促す", async (level, slackDays) => {
    const latestDay = slackDays === 2 ? "2026-12-10" : "2026-12-13";
    const blocks = [{ ...a, milestone: { latestDay, slackDays } }];
    const outlooks = [{ ...outlook(a, level), dueAt: start + 7 * DAY }];
    const { sent, ringing, advance } = await arrange({ date, blocks, outlooks });
    await advance(90);
    expect(sent).toEqual([[50, "voip"]]);
    expect(ringing).toEqual(["action"]);
  });

  it("タスクが超過でも実際の締切を過ぎた行動は促さない", async () => {
    const blocks = [{ ...a, milestone: { latestDay: "2026-12-10", slackDays: 2 } }];
    const outlooks = [{ ...outlook(a, "overdue"), dueAt: at(25) }];
    const { sent, advance } = await arrange({ date, blocks, outlooks });
    await advance(90);
    expect(sent).toEqual([]);
  });
});
