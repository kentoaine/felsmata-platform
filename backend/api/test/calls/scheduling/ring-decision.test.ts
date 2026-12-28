import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as pushes from "../../../src/calls/scheduling/apns";
import type { RingDecision } from "../../../src/calls/scheduling/ring-decision";
import { DAY, env, hostsOf, ringAnswer, rules, schedulerWithQuestion, start, token } from "./ring-support";

const minute = 60_000;
const morning = start + minute;
const normal = "cd".repeat(32);
const renewed = "ff".repeat(32);
const active = rules({ aiConsent: true });
const at = (offset: number) => new Date(morning + offset * minute).toISOString();

function ringState([init]: [RequestInit]) {
  if (typeof init.body !== "string") throw new Error("missing_body");
  return z.object({ state: z.record(z.string(), z.string()) }).parse(JSON.parse(init.body)).state;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function setup(choices: RingDecision[] = [], key = "fixture") {
  const bindings = { ...await env("CHOICE"), TYPESAFE_API_KEY: key };
  const state = await schedulerWithQuestion(bindings);
  const { object } = state;
  await object.setDevice(token, "production");
  await object.setDevice(normal, "sandbox", "push");
  await object.setRules(active);
  const jev = vi.fn<(init: RequestInit) => Promise<Response>>(() => Promise.resolve(Response.json(ringAnswer(choices.shift() ?? "ring"))));
  const apple = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response(null, { status: 200 })));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => url === "https://api.typesafe.ai/v1/systemone" ? jev(init) : apple(url, init));
  const kinds = () => apple.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"));
  const alarm = async (offset = 0) => {
    vi.setSystemTime(morning + offset * minute);
    await expect(object.alarm()).resolves.toBeUndefined();
  };
  return { ...state, jev, apple, kinds, alarm };
}

describe("鳴らす直前の判断", () => {
  it("ring は VoIP、鳴らし直しにはもう一度尋ねない", async () => {
    const { alarm, object, kinds, jev } = await setup(["ring"]);
    await alarm();
    expect((await object.status()).last).toMatchObject({ decision: "ring", decisionSource: "jev", outcome: "sent" });
    await alarm(10);
    expect(kinds()).toEqual(["voip", "voip"]);
    expect(jev).toHaveBeenCalledOnce();
    expect((await object.status()).last).not.toHaveProperty("decision");
  });

  it.each(["morning", "evening"] as const)("%s の notify は通常の通知を1通だけ送り、その日は済みにする", async kind => {
    const { object, alarm, apple, kinds, jev } = await setup(["notify"]);
    const evening = kind === "evening";
    const offset = evening ? 839 : 0;
    const schedule = evening ? rules({ aiConsent: true, morningMinutes: null, eveningMinutes: 1320 }) : active;
    await object.setRules(schedule);
    await alarm(offset);
    await object.setRules(schedule);
    await alarm(offset + 10);
    expect(kinds()).toEqual(["alert"]);
    const [url, init] = apple.mock.calls[0] ?? [];
    expect(url).toBe(`https://api.sandbox.push.apple.com:443/3/device/${normal}`);
    expect(new Headers(init?.headers).get("apns-topic")).toBe("com.felsmata.app");
    expect(new Headers(init?.headers).get("apns-expiration")).toBe("0");
    if (typeof init?.body !== "string") throw new Error("missing_body");
    const alert = evening
      ? { title: "今日の振り返り", body: "電話で、残った作業を明日以降に置き直そう。" }
      : { title: "今日の段取りを決めよう", body: "電話で、何をいつ始めるか相談しよう。" };
    expect(JSON.parse(init.body)).toEqual({
      aps: { alert, sound: "default" },
      callKind: kind,
    });
    expect(jev).toHaveBeenCalledOnce();
    expect((await object.status()).last).toMatchObject({ kind, decision: "notify", decisionSource: "jev", outcome: "sent" });
    expect((await object.status())[kind]).toBe(at(offset + 1440));
    expect(await object.answered("manual")).toBeUndefined();
  });

  it.each(["ring", "skip", "notify"] as const)("skip の30分後に %s なら、その判断で終える", async (next) => {
    const { object, alarm, kinds, jev, alarmAt } = await setup(["skip", next]);
    await alarm();
    expect((await object.status()).last).toMatchObject({ decision: "skip", decisionSource: "jev", outcome: "skipped" });
    expect(kinds()).toEqual([]);
    expect(await object.answered("manual")).toBeUndefined();
    await object.setRules(active);
    expect(alarmAt()).toBe(morning + 30 * minute);
    expect((await object.status()).morning).toBe(at(30));
    await alarm(30);
    if (next === "ring") await object.answered("morning");
    await alarm(60);
    expect(kinds()).toEqual([next === "ring" ? "voip" : "alert"]);
    expect(jev).toHaveBeenCalledTimes(2);
    expect((await object.status()).last?.decision).toBe(next === "ring" ? "ring" : "notify");
    expect((await object.status()).morning).toBe(at(1440));
    expect(await object.answered("manual")).toBeUndefined();
  });

  it("見直しは予定と後から届いた避ける帯を越えた最初の空きへ送る", async () => {
    const { object, alarm, alarmAt, kinds } = await setup(["skip", "ring"]);
    const busy = [{ start: at(25), end: at(45) }];
    await object.setRules(rules({ aiConsent: true, busy }));
    await alarm();
    expect(alarmAt()).toBe(morning + 55 * minute);
    await object.setRules(rules({ aiConsent: true, busy, avoidCalls: [{ start: at(52), end: at(70) }] }));
    expect(alarmAt()).toBe(morning + 80 * minute);
    await alarm(80);
    expect(kinds()).toEqual(["voip"]);
  });

  it.each([true, false])("見送り後に8:50へ動いた朝は、済んだ後に8:55の見直しを残さない。応答 %s", async answered => {
    const { object, alarm, kinds, jev } = await setup(["skip", "ring"]);
    await object.setRules(rules({ aiConsent: true, morningMinutes: 505 }));
    await alarm(24);
    vi.setSystemTime(start + 30 * minute);
    await object.setRules(rules({ aiConsent: true, morningMinutes: 530 }));
    await alarm(49);
    if (answered) await object.answered("morning");
    await alarm(54);
    await alarm(59);
    await alarm(64);
    expect(kinds()).toEqual(answered ? ["voip"] : ["voip", "voip"]);
    expect(jev).toHaveBeenCalledTimes(2);
    const sent = (await object.status()).rings.filter(row => row.outcome === "sent");
    expect(sent.map(row => row.at)).toEqual(answered ? [at(49)] : [at(59), at(49)]);
  });

  it.each(["Jev", "静かな日"])("見送り後に8:50へ動いた朝は、%sの通知だけで済んでも8:55の見直しを残さない", async reason => {
    const { object, alarm, kinds } = await setup(["skip", "notify"]);
    await object.setRules(rules({ aiConsent: true, morningMinutes: 505 }));
    await alarm(24);
    vi.setSystemTime(start + 30 * minute);
    if (reason === "静かな日") await object.quietFromCall(crypto.randomUUID(), Date.now());
    await object.setRules(rules({ aiConsent: true, morningMinutes: 530 }));
    await alarm(49);
    expect(await object.scheduled()).not.toContainEqual({ at: at(54), kind: "morning" });
    await alarm(54);
    await alarm(64);
    expect(kinds()).toEqual(["alert"]);
  });

  it.each([530, 540])("旧端末で朝が0時から%i分後に動き、最初の送信が通信失敗したら再送を一度だけ残す", async minutes => {
    const { object, alarm, apple, jev } = await setup();
    await object.setRules(rules({ aiConsent: true, morningMinutes: 505 }));
    jev.mockImplementationOnce(() => {
      vi.setSystemTime(Date.now() + 1000);
      return Promise.resolve(Response.json(ringAnswer("skip")));
    });
    await alarm(24);
    vi.setSystemTime(start + 31.9 * minute);
    const moved = rules({ aiConsent: true, morningMinutes: minutes });
    await object.setRules(moved);
    apple.mockRejectedValueOnce(new Error("offline"));
    const review = 54 + 1 / 60;
    const first = minutes === 530 ? 49 : review;
    await alarm(first);
    await object.setRules(moved);
    for (const time of [review, 59, review + 10, 69]) {
      if (time > first) await alarm(time);
    }
    expect((await object.status()).rings.map(row => [row.at, row.outcome])).toEqual([
      [at(first + 10), "sent"], [at(first), "failed"], [at(24 + 1 / 60), "skipped"],
    ]);
  });

  it("旧端末で8:25と8:35が両方503なら、8:40に決め直した9:00と9:10には電話をかける", async () => {
    const { object, alarm, apple } = await setup();
    await object.setRules(rules({ morningMinutes: 505 }));
    apple.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response(null, { status: 503 }));
    await alarm(24);
    await alarm(34);
    vi.setSystemTime(start + 40 * minute);
    await object.setRules(rules({ morningMinutes: 540 }));
    await alarm(59);
    await alarm(69);
    expect((await object.status()).rings.map(row => [row.at, row.outcome])).toEqual([
      [at(69), "sent"], [at(59), "sent"], [at(34), "failed"], [at(24), "failed"],
    ]);
  });

  it.each([true, false])("見直しの判断中に規則が届いても再度見直さない（新しい避ける帯 %s）", async (avoid) => {
    const { object, alarm, kinds, jev } = await setup(["skip"]);
    await alarm();
    jev.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 1000);
      await object.setRules(rules({ aiConsent: true, avoidCalls: avoid ? [{ start: at(29), end: at(60) }] : [] }));
      return Response.json(ringAnswer("notify"));
    });
    await alarm(30);
    expect((await object.status()).morning).toBe(at(1440));
    await alarm(31);
    await alarm(70);
    expect(kinds()).toEqual(avoid ? [] : ["alert"]);
    expect(jev).toHaveBeenCalledTimes(2);
  });

  it("30分後が就寝を越える夜は見直さない", async () => {
    const { object, alarm, kinds, jev } = await setup(["skip"]);
    await object.setRules(rules({ aiConsent: true, morningMinutes: null, eveningMinutes: 1430 }));
    await alarm(949);
    await alarm(979);
    expect(kinds()).toEqual([]);
    expect(jev).toHaveBeenCalledOnce();
    expect((await object.status()).evening).toBe(at(949 + 1440));
    expect(await object.answered("morning")).toBeUndefined();
  });

  it.each(["skip", "ring"] as const)("承認で就寝直前へ動いた夜の %s では見直しも鳴らし直しも置かない", async decision => {
    const { object, alarm, kinds, jev } = await setup([decision]);
    const schedule = { ...rules({ aiConsent: true, morningMinutes: null, eveningMinutes: 1320 }), eveningCallAuto: true };
    await object.setRules(schedule);
    await object.applyMissed({ kind: "missed", callKind: "evening", at: start - 7 * DAY, weekday: 3,
      reason: "busy", preferredMinutes: 0, adjustsTime: true });
    const offset = 1437 - 481;
    expect((await object.status()).evening).toBe(at(offset));
    await alarm(offset);
    await object.setRules(schedule);
    await alarm(offset + 10);
    await alarm(offset + 30);
    expect(kinds()).toEqual(decision === "skip" ? [] : ["voip"]);
    expect(jev).toHaveBeenCalledOnce();
    expect((await object.status()).evening).toBe(at(839 + 1440));
    const [state] = jev.mock.calls.map(ringState);
    expect(state).toMatchObject({ call_kind: "evening", last_missed_reason: "busy" });
    expect(state).not.toHaveProperty("preferredMinutes");
    expect(state).not.toHaveProperty("eveningShifts");
  });

  it.each([true, false])("就寝後までアラームが遅れた夜は送らない（鳴らし直し %s）", async retry => {
    const { alarm, object, kinds } = await setup(["ring"]);
    const minutes = retry ? 1427 : 1437;
    await object.setRules(rules({ aiConsent: true, morningMinutes: null, eveningMinutes: minutes }));
    if (retry) await alarm(minutes - 481);
    await alarm(1441 - 481);
    expect(kinds()).toEqual(retry ? ["voip"] : []);
    expect((await object.status()).evening).toBe(at(minutes - 481 + 1440));
  });
});

describe("判断に使えない応答と送信中の変更", () => {
  const schedule = rules({ aiConsent: true, morningMinutes: 505 });
  const updates = ["setRules", "setAgreed", "setQuestion", "focusStarted"] as const;
  const interrupt = async (object: Awaited<ReturnType<typeof setup>>["object"], update: typeof updates[number], ladder = false) => {
    if (update === "setRules") await object.setRules({ ...schedule, ladder: ladder ? {} : undefined });
    if (update === "setAgreed") await object.setAgreed([start + 90 * minute]);
    if (update === "setQuestion") await object.setQuestion(start + DAY, Date.now());
    if (update === "focusStarted") await object.focusStarted(Date.now());
  };

  it.each(updates)("Jev の返事待ちに %s が届いても、同じ朝の電話と鳴らし直しを送る", async update => {
    const { object, alarm, kinds, jev } = await setup();
    await object.setRules(schedule);
    jev.mockImplementationOnce(async () => {
      await interrupt(object, update);
      return Response.json(ringAnswer("ring"));
    });
    await alarm(24);
    await alarm(34);
    expect(kinds()).toEqual(["voip", "voip"]);
    expect((await object.status()).rings.map(row => row.at)).toEqual([at(34), at(24)]);
  });

  it("Jev の返事待ちに着信を切って戻した旧端末に、同じ朝の電話と鳴らし直しを送る", async () => {
    const { object, alarm, kinds, jev } = await setup();
    await object.setRules(schedule);
    jev.mockImplementationOnce(async () => {
      await object.setRingForCalls(false, Date.now());
      vi.setSystemTime(Date.now() + 1000);
      await object.setRingForCalls(true, Date.now());
      return Response.json(ringAnswer("ring"));
    });
    await alarm(24);
    await alarm(35);
    expect(kinds()).toEqual(["voip", "voip"]);
    expect(jev).toHaveBeenCalledOnce();
  });

  it("旧端末の合意に合う集中の開始が届いたら別環境へ送り直さない", async () => {
    const { object, alarm, apple } = await setup();
    await object.setRules(rules({ morningMinutes: null }));
    await object.setAgreed([start + 60 * minute]);
    apple.mockImplementationOnce(async () => {
      await object.focusStarted(start + 59 * minute);
      return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
    });
    await alarm(74);
    expect(apple).toHaveBeenCalledOnce();
    expect((await object.status()).last).toBeNull();
  });

  it("旧端末の合意の電話を送り終えた後、同時刻の無音同期中に同じ予約を復活させない", async () => {
    const { object, alarm, apple, kinds } = await setup();
    await object.setRules(rules({ morningMinutes: 540 }));
    const starts = [start + 20 * minute];
    await object.setAgreed(starts);
    apple.mockImplementation(async (_, init) => {
      if (new Headers(init.headers).get("apns-push-type") === "background") await object.setAgreed(starts);
      return new Response(null, { status: 200 });
    });
    await alarm(34);
    await alarm(35);
    expect(kinds()).toEqual(["voip", "background"]);
  });

  describe.each(["nudge", "checkin"])("旧端末の %s の送り直し", kind => {
    it.each([...updates, "取り消し", "着信停止"])("APNs の 400 を待つ間に %s が届いた時点で再判定する", async change => {
      const { object, alarm, apple } = await setup();
      const settings = rules({ morningMinutes: null, checkinAfter: kind === "checkin" ? [at(59)] : [] });
      const starts = kind === "nudge" ? [start + 60 * minute] : [];
      await object.setRules(settings);
      await object.setAgreed(starts);
      apple.mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + 100);
        if (change === "setRules") await object.setRules(settings);
        if (change === "setAgreed") await object.setAgreed(starts);
        if (change === "setQuestion") await object.setQuestion(start + DAY, Date.now());
        if (change === "focusStarted") await object.focusStarted(start - 100 * minute);
        if (change === "着信停止") await object.setRingForCalls(false, Date.now());
        if (change === "取り消し") {
          if (kind === "nudge") await object.setAgreed([]);
          else await object.setRules({ ...settings, checkinAfter: [] });
        }
        return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
      });
      const offset = kind === "nudge" ? 74 : 69;
      await alarm(offset);
      await alarm(offset + 1);
      if (change === "取り消し" || change === "着信停止") {
        expect(apple).toHaveBeenCalledOnce();
        expect((await object.status()).last).toBeNull();
        return;
      }
      expect(hostsOf(apple)).toEqual(["api.push.apple.com", "api.sandbox.push.apple.com"]);
      expect((await object.status()).last).toMatchObject({ kind, at: at(offset), outcome: "sent" });
    });
  });

  describe.each([true, false])("はしごあり %s", ladder => {
    it.each(["確信度0.4", "500", "壊れた応答", "通信失敗", "時間切れ"])("Jev が %s なら規則だけで朝の電話を決める", async failure => {
      const { object, alarm, kinds, jev } = await setup();
      await object.setRules({ ...schedule, ladder: ladder ? {} : undefined });
      if (failure === "確信度0.4") jev.mockResolvedValueOnce(Response.json(ringAnswer("ring", {
        probabilities: { ring: 0.6, notify: 0.3, skip: 0.1 }, confidence: 0.4,
      })));
      if (failure === "500") jev.mockResolvedValueOnce(new Response(null, { status: 500 }));
      if (failure === "壊れた応答") jev.mockResolvedValueOnce(Response.json({}));
      if (failure === "通信失敗") jev.mockRejectedValueOnce(new Error("offline"));
      if (failure === "時間切れ") {
        const controller = new AbortController();
        vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
        jev.mockImplementationOnce(() => {
          controller.abort();
          return Promise.resolve(Response.json(ringAnswer("notify")));
        });
      }
      await alarm(24);
      expect((await object.status()).last).toMatchObject({ at: at(24), decision: "ring", decisionSource: "default" });
      await alarm(34);
      expect(kinds()).toEqual(ladder ? ["voip"] : ["voip", "voip"]);
      expect(jev).toHaveBeenCalledOnce();
    });

    it("APNs の 503 から10分後、再同期を挟んでも一度だけ送り直す", async () => {
      const { object, apple, alarm, kinds, jev } = await setup();
      const settings = { ...schedule, ladder: ladder ? {} : undefined };
      await object.setRules(settings);
      apple.mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status: 503 }));
      await alarm(24);
      expect((await object.status()).last).toMatchObject({ at: at(24), outcome: "failed", status: 503 });
      await object.setRules(settings);
      await alarm(33);
      expect(kinds()).toEqual(["voip"]);
      await alarm(34);
      await alarm(44);
      expect(kinds()).toEqual(["voip", ladder ? "alert" : "voip"]);
      expect((await object.status()).last).toMatchObject({ at: at(34), outcome: "sent" });
      expect(jev).toHaveBeenCalledOnce();
    });

    it.each(["setRules", "focusStarted"] as const)("APNs の 400 を待つ間に %s が届いても別環境で同じ朝の電話を送る", async update => {
      const { object, alarm, apple } = await setup();
      await object.setRules({ ...schedule, ladder: ladder ? {} : undefined });
      apple.mockImplementationOnce(async () => {
        await interrupt(object, update, ladder);
        return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
      });
      await alarm(24);
      expect(hostsOf(apple)).toEqual(["api.push.apple.com", "api.sandbox.push.apple.com"]);
      expect((await object.status()).last).toMatchObject({ at: at(24), kind: "morning", outcome: "sent" });
    });
  });

  it.each(["ring", "notify"] as const)("夜の %s と10分後の通知が両方 503 でもそれ以上は送らない", async decision => {
    const { object, apple, alarm, kinds, jev } = await setup([decision]);
    await object.setRules(rules({ morningMinutes: null, eveningMinutes: 1320, aiConsent: true, ladder: {} }));
    apple.mockImplementation(() => Promise.resolve(Response.json({ reason: "ServiceUnavailable" }, { status: 503 })));
    await alarm(839);
    await alarm(849);
    await alarm(859);
    expect(kinds()).toEqual([decision === "ring" ? "voip" : "alert", "alert"]);
    expect(jev).toHaveBeenCalledOnce();
    expect((await object.status()).rings.map(row => row.at)).toEqual([at(849), at(839)]);
    expect(await object.answered("manual")).toBeUndefined();
  });

  it.each([true, false])("Jev の判定中に通話で静かにするよう頼まれた朝は通知だけ。はしごあり %s", async ladder => {
    const { object, alarm, kinds, jev } = await setup();
    await object.setRules({ ...schedule, ladder: ladder ? {} : undefined });
    jev.mockImplementationOnce(async () => {
      await object.quietFromCall(crypto.randomUUID(), Date.now());
      return Response.json(ringAnswer("ring"));
    });
    await alarm(24);
    expect(kinds()).toEqual(["alert"]);
  });

  it.each(["同時刻", "削除", "時刻変更"])("朝の判定中の再同期で予定が%sなら、朝と重ならない予定前の知らせだけを送る", async change => {
    const { object, alarm, kinds, jev } = await setup();
    const deviceId = crypto.randomUUID();
    const settings = rules({
      morningMinutes: 505, aiConsent: true, ladder: { beforeEventDeviceId: deviceId }, busy: [{ start: at(54), end: at(69) }],
    });
    await object.setDevice(token, "production", "voip", deviceId);
    await object.setRules(settings);
    jev.mockImplementationOnce(async () => {
      const later = [{ start: morning + 104 * minute, end: morning + 119 * minute }];
      await object.setRules({ ...settings, busy: change === "時刻変更" ? later : change === "削除" ? [] : settings.busy });
      return Response.json(ringAnswer("ring"));
    });
    await alarm(24);
    expect(kinds()).toEqual(["voip"]);
    await alarm(74);
    expect(kinds()).toEqual(change === "時刻変更" ? ["voip", "alert"] : ["voip"]);
  });

  it.each(["鍵なし", "同意なし", "時間切れ", "通信失敗", "5xx", "確信度不足", "確率の欠落", "質問違い", "本文違い"])(
    "%s は既定で1回鳴らし、アラームを失敗させない", async (failure) => {
      const { object, alarm, kinds, jev } = await setup([], failure === "鍵なし" ? "" : "fixture");
      if (failure === "同意なし") await object.setRules(rules({ aiConsent: false }));
      if (failure === "時間切れ") {
        const controller = new AbortController();
        vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
          expect(ms).toBe(2500);
          return controller.signal;
        });
        jev.mockImplementationOnce(() => {
          controller.abort();
          return Promise.resolve(Response.json(ringAnswer("skip")));
        });
      }
      if (failure === "通信失敗") jev.mockRejectedValueOnce(new Error("offline"));
      if (failure === "5xx") jev.mockResolvedValueOnce(new Response(null, { status: 503 }));
      if (failure === "確信度不足") jev.mockResolvedValueOnce(Response.json(ringAnswer("notify", {
        probabilities: { ring: 0.1, notify: 0.8, skip: 0.1 }, confidence: 0.7,
      })));
      if (failure === "確率の欠落") jev.mockResolvedValueOnce(Response.json(ringAnswer("notify", { probabilities: { notify: 1 } })));
      if (failure === "質問違い") jev.mockResolvedValueOnce(Response.json({ ...ringAnswer("notify"), answers: { style: {} } }));
      if (failure === "本文違い") jev.mockResolvedValueOnce(new Response("<html>"));
      await alarm();
      expect(kinds()).toEqual(["voip"]);
      expect(jev).toHaveBeenCalledTimes(["鍵なし", "同意なし"].includes(failure) ? 0 : 1);
      expect((await object.status()).last).toMatchObject({ decision: "ring", decisionSource: "default" });
    });

  it.each(["サインアウト", "避ける帯", "停止", "時刻変更", "予定"])("Jev 待ちに%sが入ったら古い予定では送らない", async (change) => {
    const { object, alarm, kinds, jev, values, alarmAt, syncAt } = await setup();
    jev.mockImplementationOnce(async () => {
      if (change === "サインアウト") await object.clear();
      if (change === "避ける帯") await object.setRules(rules({ avoidCalls: [{ start: at(-1), end: at(60) }] }));
      if (change === "停止") await object.setRules(rules({ morningMinutes: null }));
      if (change === "時刻変更") await object.setRules(rules({ morningMinutes: 530 }));
      if (change === "予定") await object.setRules(rules({ busy: [{ start: at(-1), end: at(60) }] }));
      return Response.json(ringAnswer("notify"));
    });
    await alarm();
    expect(kinds()).toEqual([]);
    if (change === "サインアウト") {
      expect(values.size).toBe(0);
      expect(alarmAt()).toBe(syncAt());
    }
    if (change === "予定" || change === "避ける帯") expect((await object.status()).morning).toBe(at(70));
    if (change === "時刻変更") expect((await object.status()).morning).toBe(at(49));
  });

  it.each(["voip", "push"] as const)("判断中の %s 再登録は最新のトークンと環境で送る", async channel => {
    const { object, alarm, apple, jev } = await setup();
    jev.mockImplementationOnce(async () => {
      await object.setDevice(renewed, "production", channel);
      return Response.json(ringAnswer(channel === "voip" ? "ring" : "notify"));
    });
    await alarm();
    expect(apple.mock.calls[0]?.[0]).toBe(`https://api.push.apple.com:443/3/device/${renewed}`);
  });

  it("判断中に同意を取り消したら結果は採用せず、次回も外部に送らない", async () => {
    const { object, alarm, jev, kinds } = await setup();
    jev.mockImplementationOnce(async () => {
      await object.revokeAIConsent();
      return Response.json(ringAnswer("notify"));
    });
    await alarm();
    await object.answered("morning");
    await alarm(1440);
    expect(kinds()).toEqual(["voip", "voip"]);
    expect(jev).toHaveBeenCalledOnce();
  });

  it("通知の410は通常の登録だけを消し、その日は終わる", async () => {
    const { object, alarm, apple, values, kinds } = await setup(["notify"]);
    apple.mockResolvedValueOnce(Response.json({ reason: "Unregistered" }, { status: 410 }));
    await alarm();
    await alarm(10);
    expect(kinds()).toEqual(["alert"]);
    expect(values.has("pushToken")).toBe(false);
    expect(values.get("voipToken")).toBe(token);
    expect((await object.status()).last).toMatchObject({ outcome: "failed", status: 410, decision: "notify" });
  });

  it.each(["notify", "ring"] as const)("%s の配信が例外でもアラームを再実行させない", async decision => {
    const { alarm, object } = await setup([decision]);
    vi.spyOn(pushes, decision === "notify" ? "deliverCallAlert" : "deliverVoipPush").mockRejectedValueOnce(new Error("offline"));
    await alarm();
    await alarm();
    expect((await object.status()).rings).toHaveLength(1);
    expect((await object.status()).last).toMatchObject({ outcome: "failed", decision });
  });

  it("試しの着信、取りかかり、声かけは Jev なしで鳴らす", async () => {
    const { object, alarm, jev, kinds } = await setup();
    await object.setRules(rules({ morningMinutes: null, aiConsent: true, checkinAfter: [at(70)] }));
    await object.setAgreed([morning]);
    await object.ringTest(60);
    await alarm();
    await alarm(15);
    await alarm(80);
    expect(jev).not.toHaveBeenCalled();
    expect(kinds()).toEqual(["voip", "voip", "voip"]);
    expect(await object.answered("manual")).toBeUndefined();
  });

  it("曜日の応答履歴と承認した理由は次の同じ曜日の着信だけに渡す", async () => {
    const { object, jev, alarm } = await setup(["ring", "notify", "notify"]);
    await alarm();
    await alarm(10);
    await alarm(11);
    const missed = await object.answered("manual");
    expect(missed).toMatchObject({ weekday: 3, at: morning });
    await object.applyMissed({ kind: "missed", callKind: "morning", weekday: 3, at: morning, reason: "commuting", preferredMinutes: null });
    await alarm(1440);
    vi.setSystemTime(morning + 7 * DAY - minute);
    await object.setRules(active);
    await alarm(7 * 1440);
    const states = jev.mock.calls.map(ringState);
    expect(states[1]).toMatchObject({ recent_answer_rate: "unknown", last_missed_reason: "none", missed_streak: "0" });
    expect(states[2]).toMatchObject({ recent_answer_rate: "rarely", last_missed_reason: "commuting", missed_streak: "1" });
  });
});

it.each(["切", "回答済み"])("問いだけの着信の判断を待つ間に%sになったら通常通知も再試行も送らない", async why => {
  const { object, alarm, jev, apple, alarmAt, syncAt } = await setup();
  jev.mockImplementationOnce(async () => {
    if (why === "切") await object.setRingForCalls(false, Date.now());
    else await object.setQuestion(0, Date.now());
    return Response.json(ringAnswer("notify"));
  });
  await alarm();
  expect(apple).not.toHaveBeenCalled();
  expect(alarmAt()).toBe(syncAt());
});

it.each(["ring", "skip"] as const)("Jev の判断中に切に変えたら %s を破棄し、未完了の朝の通知を一度だけ送る", async choice => {
  const { object, alarm, jev, apple, kinds } = await setup();
  await object.setTaskContact(true, start);
  jev.mockImplementationOnce(async () => {
    await object.setRingForCalls(false, Date.now());
    return Response.json(ringAnswer(choice));
  });
  await alarm();
  await alarm(10);
  expect(jev).toHaveBeenCalledOnce();
  expect(kinds()).toEqual(["alert"]);
  expect(apple.mock.calls[0]?.[1].body).toContain('"callKind":"morning"');
  expect((await object.status()).last).toMatchObject({ decision: "notify", decisionSource: "default" });
});

it.each(["ring", "notify"] as const)("APNs の応答を待つ間に切ったら %s を別環境で再送しない", async decision => {
  const { alarm, apple, object, values } = await setup([decision]);
  apple.mockImplementationOnce(async () => {
    await object.setRingForCalls(false, Date.now());
    return Response.json({ reason: "BadDeviceToken" }, { status: 400 });
  });
  await alarm();
  expect(apple).toHaveBeenCalledOnce();
  expect(values.has(decision === "ring" ? "voipToken" : "pushToken")).toBe(true);
  expect(await object.scheduled()).toEqual([]);
});
