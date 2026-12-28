import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, request, userId } from "../../groups/group-request";
import { taskRow } from "../../tasks/task-tree-api";
import { DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const at = (minutes: number) => start + minutes * minute;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();
const morningSync = 35;
const eveningSync = 815;
const day = DAY / minute;
const schedule = rules({ morningMinutes: 540, eveningMinutes: 1320 });

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup(ringForCalls = false) {
  const state = scheduler({ ...await env("INBOX"), TIME_ZONE: "Asia/Tokyo" });
  const { object } = state;
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  const profile = {
    user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450, metric_sources: {},
    morning_call_minutes: 540, morning_call_auto: false, evening_call_minutes: 1320, evening_call_auto: false,
    onboarded_at: iso(-1) as string | null, ring_for_calls: ringForCalls,
  };
  const inbox: ReturnType<typeof taskRow>[] = [];
  const alerts: unknown[] = [];
  const backgrounds: number[] = [];
  let alertStatus = 200;
  fakeDb().mockImplementation((url, init) => {
    if (url.hostname === "api.push.apple.com") {
      const kind = new Headers(init.headers).get("apns-push-type");
      if (kind === "background") backgrounds.push(Date.now());
      else if (kind === "alert" && typeof init.body === "string") alerts.push(JSON.parse(init.body));
      else throw new Error("unexpected_push");
      return new Response(null, { status: kind === "alert" ? alertStatus : 200 });
    }
    if (url.pathname.endsWith("/fm_profiles")) return Response.json([profile]);
    if (url.pathname.endsWith("/fm_tasks") && !url.searchParams.has("planned_at")
      && url.searchParams.get("status") !== "eq.done") return Response.json(inbox);
    return Response.json([]);
  });
  const list = async () => { expect((await request("GET", "/v1/tasks", undefined, { bindings })).status).toBe(200); };
  const open = async () => { expect((await request("GET", "/v1/me", undefined, { bindings })).status).toBe(200); };
  const sync = async () => { expect((await request("PUT", "/v1/calls/schedule", schedule, { bindings })).status).toBe(200); };
  const add = (minutes: number) => inbox.push(taskRow({
    title: "候補の題名", source: "mcp", status: "inbox", created_at: iso(minutes),
  }));
  async function background(minutes: number, loadProfile = true) {
    vi.setSystemTime(at(minutes));
    await object.alarm();
    expect(backgrounds.at(-1)).toBe(at(minutes));
    vi.setSystemTime(at(minutes) + 1000);
    if (loadProfile) await open();
    await list();
  }
  await object.setDevice(token, "production", "push");
  await sync();
  return { ...state, profile, inbox, alerts, list, open, sync, add, background, fail: () => { alertStatus = 503; } };
}

const alert = {
  aps: { alert: { title: "新しい候補が届きました", body: "タスクにするか、電話で一緒に確かめよう。" }, sound: "default" },
  callKind: "intake",
};

describe("アプリの無音同期で気づいた新しい候補", () => {
  it.each([true, false])("裏起動でプロフィールを読み直しても電話 %s で同じ計画日に一度だけ。件名・IDを含めない", async ring => {
    const { alerts, list, sync, add, background, inbox, values, object } = await setup(ring);
    await list();
    add(1);
    add(2);
    await background(morningSync);
    await Promise.all([sync(), sync()]);
    expect(alerts).toEqual([alert]);
    expect((await object.status()).rings).toEqual([]);
    expect(JSON.stringify([...values])).not.toContain("候補の題名");
    for (const task of inbox) expect(JSON.stringify([...values])).not.toContain(task.id);
    add(100);
    await background(eveningSync);
    await sync();
    expect(alerts).toEqual([alert]);
    add(day + 5);
    await background(morningSync + day, false);
    await sync();
    expect(alerts).toEqual([alert, alert]);
  });

  it.each(["初回の一覧", "既読", "画面を開く", "取り下げ", "静かな日", "設定中", "期限切れ", "送信保留"])(
    "%s では通知しない", async condition => {
      const { profile, alerts, list, sync, add, background, inbox, open, object, values } = await setup();
      if (condition === "既読") add(-2);
      if (condition !== "初回の一覧") await list();
      if (condition !== "既読") add(2);
      if (condition === "静かな日") await object.quietFromCall(crypto.randomUUID(), start);
      await background(morningSync);
      if (condition === "画面を開く") await open();
      if (condition === "取り下げ") {
        inbox.length = 0;
        vi.setSystemTime(Date.now() + 1);
        await list();
      }
      if (condition === "設定中") profile.onboarded_at = null;
      if (condition === "期限切れ") vi.setSystemTime(at(60));
      if (condition === "送信保留") values.set("apnsUntil", at(65));
      await sync();
      expect(alerts).toEqual([]);
    });

  it("通常の一覧更新で見た候補を後の同期で送り直さない", async () => {
    const { alerts, list, sync, add, background } = await setup();
    await list();
    add(2);
    vi.setSystemTime(at(5));
    await list();
    await sync();
    await background(morningSync);
    await sync();
    expect(alerts).toEqual([]);
  });

  it("朝のおまかせで起床5分前に同期したら、候補は起床まで待つ", async () => {
    const { object, profile, alerts, list, sync, add, background, alarmAt } = await setup();
    profile.morning_call_auto = true;
    profile.wake_minutes = 520;
    await sync();
    await list();
    add(1);
    await background(morningSync);
    await sync();
    expect(alerts).toEqual([]);
    expect(alarmAt()).toBe(at(40));
    vi.setSystemTime(at(40));
    await object.alarm();
    expect(alerts).toEqual([alert]);
    expect(alarmAt()).toBe(at(60));
  });

  it("障害時は1時間保留し、同日の同期で二重送信しない", async () => {
    const { alerts, list, sync, add, background, values, fail } = await setup();
    await list();
    add(1);
    await background(morningSync);
    fail();
    await sync();
    expect(values.get("apnsUntil")).toBe(Date.now() + 60 * minute);
    await sync();
    expect(alerts).toEqual([alert]);
  });
});
