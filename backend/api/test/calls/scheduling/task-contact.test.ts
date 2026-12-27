import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, request, userId } from "../../groups/group-request";
import { day, server } from "../../planning/question-api";
import { fakeEditNode, fakeNode } from "../../tasks/fake-task-tree";
import { taskRow } from "../../tasks/task-tree-api";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const iso = (offset: number) => new Date(start + offset * minute).toISOString();
const daily = rules({ morningMinutes: 481, eveningMinutes: 1320 });

async function setup(status: "open" | "inbox") {
  const task = taskRow({ status });
  const tasks = [task];
  const profile = {
    onboarded_at: iso(-1), ring_for_calls: true, morning_call_auto: false, wake_minutes: 450, evening_call_minutes: 1320,
  };
  fakeDb().mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_profiles")) return Response.json([profile]);
    if (url.pathname.endsWith("/fm_task_nodes")) return Response.json(task.fm_task_nodes.filter(node =>
      url.searchParams.get("id") === "eq." + node.id));
    if (url.pathname.endsWith("/rpc/fm_edit_task_node")) {
      return Response.json(fakeEditNode(task, typeof init.body === "string" ? JSON.parse(init.body) : null));
    }
    if (url.pathname.endsWith("/rpc/fm_complete_task")) {
      task.status = "done";
      return Response.json(null);
    }
    if (!url.pathname.endsWith("/fm_tasks")) return Response.json([]);
    if (init.method === "DELETE") {
      tasks.splice(0, 1);
      return new Response(null, { status: 204 });
    }
    if (url.searchParams.has("planned_at")) {
      expect(url.searchParams.get("status")).toBe("eq.open");
      return Response.json([]);
    }
    if (url.searchParams.get("id")) return Response.json([task]);
    expect(url.searchParams.get("status")).toBe("in.(open,inbox)");
    return Response.json(tasks.filter(row => row.status !== "done"));
  });
  const state = scheduler({ ...await env("TASKS"), TIME_ZONE: "Asia/Tokyo", TYPESAFE_API_KEY: "fixture" });
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => state.object } };
  const sync = (extra: object = {}) => request("PUT", "/v1/calls/schedule", { ...daily, ...extra }, { bindings });
  const change = (method: "PATCH" | "DELETE") => request(method, "/v1/tasks/" + task.id,
    method === "PATCH" ? { status: "done" } : undefined, { bindings });
  return { ...state, bindings, profile, sync, task, tasks, change };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("今日の未完了と候補による朝夜の連絡", () => {
  it.each([[240, true], [240, false], [245, true], [264, false], [265, true], [265, false]] as const)(
    "朝が0時から %i 分、電話 %s のとき、25分前に未完了を確認して朝に一度届ける", async (morningMinutes, ring) => {
      const morning = start + (morningMinutes - 480) * minute;
      const syncAt = morning - 25 * minute;
      vi.setSystemTime(syncAt - minute);
      const { object, profile, sync, alarmAt } = await setup("open");
      Object.assign(profile, { ring_for_calls: ring, wake_minutes: 240 });
      await object.setDevice(token, "production");
      await object.setDevice(token, "production", "push");
      const input = { morningMinutes, eveningMinutes: null, ladder: ring ? {} : undefined };
      expect(await (await sync(input)).json()).toEqual({ calls: [] });
      expect(alarmAt()).toBe(syncAt);
      const db = fetch;
      const sends = apns(200);
      vi.setSystemTime(syncAt);
      await object.alarm();
      vi.stubGlobal("fetch", db);
      vi.setSystemTime(syncAt + 1000);
      expect(await (await sync(input)).json()).toEqual({ calls: [{ kind: "morning", at: new Date(morning).toISOString() }] });
      expect(alarmAt()).toBe(morning);
      vi.stubGlobal("fetch", sends);
      vi.setSystemTime(morning);
      await object.alarm();
      await object.alarm();
      expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type")))
        .toEqual(["background", ring ? "voip" : "alert"]);
    });

  it("朝の同期時刻より前に確認した前日の残件だけでは翌朝を予約しない", async () => {
    vi.setSystemTime(start - 241 * minute);
    const { sync } = await setup("open");
    expect(await (await sync()).json()).toEqual({ calls: [] });
  });

  it("最後の行動を完了すると朝夜の予約が外れ、取り消すと同期を待たずに戻る", async () => {
    const { object, task, bindings, sync } = await setup("open");
    const first = fakeNode(task, "下書きを作る");
    const last = fakeNode(task, "見直す");
    const mark = (id: string, done: boolean) => request("PATCH", "/v1/nodes/" + id, { done }, { bindings });
    const scheduled = async () => (await object.scheduled()).map(call => call.kind);
    expect((await sync()).ok).toBe(true);
    vi.setSystemTime(start + 1);
    expect((await mark(first.id, true)).ok).toBe(true);
    expect(await scheduled()).toEqual(["morning", "evening"]);
    vi.setSystemTime(start + 2);
    expect((await mark(last.id, true)).ok).toBe(true);
    expect(await scheduled()).toEqual([]);
    vi.setSystemTime(start + 3);
    expect((await mark(last.id, false)).ok).toBe(true);
    expect(await scheduled()).toEqual(["morning", "evening"]);
  });

  it.each([["open", "PATCH"], ["inbox", "DELETE"]] as const)(
    "問いがなくても %s を一件持つ人に朝夜だけを予約し、最後の一件の %s で取り消す", async (status, method) => {
      const { object, sync, change } = await setup(status);
      expect(await (await sync()).json()).toEqual({ calls: [
        { kind: "morning", at: iso(1) }, { kind: "evening", at: iso(840) },
      ] });
      vi.setSystemTime(start + 1);
      expect((await change(method)).ok).toBe(true);
      expect(await object.scheduled()).toEqual([]);
      expect(await (await sync()).json()).toEqual({ calls: [] });
    });

  it("一件残っていれば継続し、翌朝に前日の状態を持ち越さない", async () => {
    const { object, tasks, sync, change } = await setup("open");
    tasks.push(taskRow({ status: "inbox" }));
    await sync();
    vi.setSystemTime(start + 1);
    expect((await change("PATCH")).ok).toBe(true);
    expect((await object.scheduled()).map(call => call.kind)).toEqual(["morning", "evening"]);
    await object.setDevice(token, "production");
    const sends = apns(200);
    vi.setSystemTime(start + DAY + minute);
    await object.alarm();
    expect(sends).not.toHaveBeenCalled();
    expect(await object.scheduled()).toEqual([]);
  });

  it("問いに答えても朝夜は残り、最後の完了後は古い計画も鳴らし直しも戻らない", async () => {
    const { object, sync, change } = await setup("open");
    await sync();
    await object.setQuestion(start + DAY, start);
    await object.setQuestion(0, start + 1);
    await object.setDevice(token, "production");
    const dbFetch = fetch;
    const sends = apns(200);
    vi.setSystemTime(start + minute);
    await object.alarm();
    expect(sends).toHaveBeenCalledOnce();
    expect((await object.scheduled()).map(call => call.at)).toEqual([iso(11), iso(840)]);
    await object.setQuestion(start + DAY, Date.now());
    vi.setSystemTime(start + 2 * minute);
    vi.stubGlobal("fetch", dbFetch);
    expect((await change("PATCH")).ok).toBe(true);
    await object.setTaskContact(true, start);
    expect(await object.scheduled()).toEqual([]);
  });

  it("時刻を設定した人の計画を更新すると問いがなくても朝夜を予約し、予定後の着信は増やさない", async () => {
    vi.setSystemTime(Date.parse(day.now));
    const { object } = scheduler(await env("TODAY"));
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
    const { profile } = server();
    Object.assign(profile, { onboarded_at: day.now, ring_for_calls: true, morning_call_minutes: 541, evening_call_minutes: 1320 });
    await object.setRules(rules({ morningMinutes: 541, eveningMinutes: 1320, checkinAfter: ["2026-12-07T12:00:00+09:00"] }));
    const response = await request("POST", "/v1/plan/today", day, { bindings });
    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("decision.question.contact", true);
    expect((await object.scheduled()).map(call => call.kind)).toEqual(["morning", "evening"]);
  });
});

describe("電話を切にした人の朝夜の通知", () => {
  async function notifications() {
    const { object, profile, sync } = await setup("open");
    Object.assign(profile, { ring_for_calls: false, ai_consent_version: "ai-v2", ai_consent_at: iso(-1) });
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    expect((await sync({ aiConsent: true, checkinAfter: [iso(90)] })).status).toBe(200);
    const sends = apns(200);
    const wake = async (offset: number) => {
      vi.setSystemTime(start + offset * minute);
      await object.alarm();
    };
    return { object, sends, wake };
  }

  it("朝夜を一通ずつ出し、Jev・VoIP・鳴らし直し・予定後の電話は出さない", async () => {
    const { object, sends, wake } = await notifications();
    for (const offset of [1, 11, 100, 840, 850]) await wake(offset);
    expect(sends.mock.calls.map(([url, init]) => [new URL(url).hostname, new Headers(init.headers).get("apns-push-type")]))
      .toEqual([["api.push.apple.com", "alert"], ["api.push.apple.com", "alert"]]);
    expect(sends.mock.calls[0]?.[1].body).toContain('"callKind":"morning"');
    expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"evening"');
    expect((await object.status()).rings.map(row => row.decision)).toEqual(["notify", "notify"]);
    expect(await object.scheduled()).toEqual([]);
  });

  it("静かな日は通知を止め、再開後に同じ依頼が再送されても夜は一通だけ届ける", async () => {
    const { object, sends, wake } = await notifications();
    const id = crypto.randomUUID();
    await object.quietFromCall(id, start);
    await wake(1);
    expect(sends).not.toHaveBeenCalled();
    await object.resumeCalls();
    await object.resumeCalls();
    await object.quietFromCall(id, start);
    await wake(840);
    expect(sends).toHaveBeenCalledOnce();
    expect(sends.mock.calls[0]?.[1].body).toContain('"callKind":"evening"');
  });
});

describe("寝る準備に入ってから就寝するまでの夜の連絡", () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])(
    "23時30分の連絡は届き、就寝後へは持ち越さない。電話 %s、はしご %s", async (ringForCalls, ladder) => {
      const { object } = scheduler(await env("WINDDOWN"));
      await object.setDevice(token, "production");
      await object.setDevice(token, "production", "push");
      await object.setRules({ ...rules({
        morningMinutes: null, eveningMinutes: 1410, ladder: ladder ? {} : undefined,
      }), ringForCalls });
      await object.setTaskContact(true, start);
      const sends = apns(200);
      vi.setSystemTime(start + 930 * minute);
      await object.alarm();
      expect(sends).toHaveBeenCalledOnce();
      expect(new Headers(sends.mock.calls[0]?.[1].headers).get("apns-push-type")).toBe(ringForCalls ? "voip" : "alert");
      expect(sends.mock.calls[0]?.[1].body).toContain('"evening"');
      vi.setSystemTime(start + 960 * minute);
      await object.alarm();
      expect(sends).toHaveBeenCalledOnce();
    });

  it.each([[1410, 2], [1430, 1]])("夜の送信失敗後の通知も就寝前だけに限る。設定は %i 分", async (minutes, count) => {
    const { object } = scheduler(await env("NIGHTRETRY"));
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    await object.setRules(rules({ morningMinutes: null, eveningMinutes: minutes, ladder: {} }));
    await object.setTaskContact(true, start);
    const sends = apns(200).mockResolvedValueOnce(Response.json({ reason: "ServiceUnavailable" }, { status: 503 }));
    for (const offset of [0, 10]) {
      vi.setSystemTime(start + (minutes - 480 + offset) * minute);
      await object.alarm();
    }
    expect(sends).toHaveBeenCalledTimes(count);
    if (count === 2) expect(sends.mock.calls[1]?.[1].body).toContain('"callKind":"evening"');
  });
});
