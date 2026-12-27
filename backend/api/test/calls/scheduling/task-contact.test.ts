import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, request, userId } from "../../groups/group-request";
import { day, server } from "../../planning/question-api";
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
    if (url.pathname.endsWith("/rpc/fm_complete_task")) {
      task.status = "done";
      return Response.json(null);
    }
    if (!url.pathname.endsWith("/fm_tasks")) return Response.json([]);
    if (init.method === "DELETE") {
      tasks.splice(0, 1);
      return new Response(null, { status: 204 });
    }
    if (url.searchParams.get("select") === "planned_at") return Response.json([]);
    if (url.searchParams.get("id")) return Response.json([task]);
    expect(url.searchParams.get("status")).toBe("in.(open,inbox)");
    return Response.json(tasks.filter(row => row.status !== "done"));
  });
  const state = scheduler({ ...await env("TASKS"), TIME_ZONE: "Asia/Tokyo" });
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => state.object } };
  const sync = () => request("PUT", "/v1/calls/schedule", daily, { bindings });
  const change = (method: "PATCH" | "DELETE") => request(method, "/v1/tasks/" + task.id,
    method === "PATCH" ? { status: "done" } : undefined, { bindings });
  return { ...state, bindings, profile, sync, tasks, change };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("今日の未完了と候補による朝夜の連絡", () => {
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
