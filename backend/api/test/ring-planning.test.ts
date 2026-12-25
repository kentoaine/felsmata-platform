import { afterEach, describe, expect, it, vi } from "vitest";
import type { LadderPlan } from "../src/call-rules";
import type { CallRulesInput } from "../src/scheduler";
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
  apns(200).mockImplementation((_, init) => {
    const type = new Headers(init.headers).get("apns-push-type");
    if (type && type !== "background") sent.push([(Date.now() - start) / minute, type]);
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  await object.setDevice(token, "production", "voip", deviceId);
  await object.setDevice("cd".repeat(32), "production", "push");
  const sync = (current: LadderPlan, change: Partial<CallRulesInput> = {}) =>
    object.setRules(rules({ morningMinutes: null, ...options, ...change,
      ladder: { beforeEventDeviceId: deviceId, ...options.ladder, plan: current } }));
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
  return { object, alarmAt, values, sent, sync, advance };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("集中と見送り", () => {
  it("8:31 に見送った行動が計画から外れて締切が危なくなっても、10分後の通知だけにする", async () => {
    const { object, sync, sent, advance } = await arrange({ date, blocks: [a], outlooks: [outlook(a)] });
    await advance(31);
    expect(await object.notStarted({ actionId: a.actionId })).toBe("keep");
    await sync({ date, blocks: [], outlooks: [outlook(a, "short")] });
    await advance(40);
    expect(sent).toEqual([]);
    await advance(100);
    expect(sent).toEqual([[41, "alert"]]);
  });

  it.each([30, 31])("別のタスクの悪化を待つ間に8:%iに見送ったら、直後の10分間だけ通知にする", async declined => {
    const plan = { date, blocks: [a], outlooks: [outlook(a), outlook(b)] };
    const { object, sync, sent, advance } = await arrange(plan);
    await advance(30);
    await sync({ ...plan, outlooks: [outlook(a), outlook(b, "short")] });
    await advance(declined);
    await object.notStarted({ actionId: a.actionId });
    await advance(60);
    expect(sent).toEqual([[40, declined === 30 ? "voip" : "alert"]]);
  });

  it("8:35 に始めた25分の集中は再同期で行動が消えても続き、別の締切の相談は9:00に判定する", async () => {
    const plan = { date, blocks: [a], outlooks: [outlook(a), outlook(b)] };
    const { object, sync, sent, advance, alarmAt } = await arrange(plan);
    await advance(35);
    await object.focusStarted(Date.now(), a.actionId);
    await advance(40);
    await sync({ date, blocks: [], outlooks: [outlook(b, "short")] });
    await advance(59);
    expect(sent).toEqual([]);
    expect(alarmAt()).toBe(at(60));
    await advance(60);
    expect(sent).toEqual([[60, "voip"]]);
  });

  it.each(["継続", "開始済み", "期限切れ"] as const)("8:44 に集中を始めると別の行動は9:05に鳴らさず、9:09に再判定する。%s", async state => {
    const dueAt = state === "期限切れ" ? at(68) : start + DAY;
    const plan = { date, blocks: [a, b], outlooks: [outlook(a, "ok"), { ...outlook(b), dueAt }] };
    const { object, sync, sent, advance } = await arrange(plan);
    await advance(44);
    await object.focusStarted(Date.now(), a.actionId);
    await advance(65);
    expect(sent).toEqual([]);
    if (state === "開始済み") await object.focusStarted(Date.now(), b.actionId);
    await sync(plan);
    await advance(90);
    expect(sent).toEqual(state === "継続" ? [[69, "voip"]] : []);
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

  it("積極的では通常の開始の促しと同じ5分後に悪化を知らせる", async () => {
    const { sync, sent, advance } = await arrange({ date, blocks: [], outlooks: [outlook(b)] },
      { ladder: { intensity: "proactive" } });
    await sync({ date, blocks: [], outlooks: [outlook(b, "short")] });
    await advance(10);
    expect(sent).toEqual([[5, "voip"]]);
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
    else await object.quietFromCall(Date.now());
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
    const blocks = [870, 920, 980, 1040].map(action);
    const { object, sent, advance } = await arrange({ date, blocks, outlooks: blocks.map(row => outlook(row)) },
      { bedtimeMinutes: 1620, ladder: { intensity: "gentle" } });
    await advance(880);
    if (response === "応答して上限") await object.answered("nudge");
    await advance(1050);
    expect(sent).toEqual([[880, "voip"], [930, "alert"], [990, "alert"], [1050, "alert"]]);
  });

  it("通常の強さでも22:40の不在を翌0:30まで引き継ぐ", async () => {
    const blocks = [870, 980].map(action);
    const { sent, advance } = await arrange({ date, blocks, outlooks: blocks.map(row => outlook(row)) },
      { bedtimeMinutes: 1620 });
    await advance(990);
    expect(sent).toEqual([[880, "voip"], [990, "alert"]]);
  });
});
