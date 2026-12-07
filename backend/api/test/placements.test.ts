import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import type { DayPlan } from "../src/day-plan";
import { Db } from "../src/db";
import type { TaskWithSteps } from "../src/models";
import { plan } from "../src/routes/plan";
import { tasks } from "../src/routes/tasks";

const now = "2026-12-07T08:30:00+09:00";
const date = "2026-12-07";
const userId = "00000000-0000-4000-8000-000000000001";
const taskId = "11111111-1111-4111-8111-111111111111";
const stepIds = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const task: TaskWithSteps = {
  id: taskId, title: "発表資料", goal: "原稿を共有する", source: "manual", status: "open", load: "heavy",
  due_at: null, category_id: null, created_at: now, completed_at: null,
  fm_task_steps: stepIds.map((id, position) => ({
    id, position, task_id: taskId, title: "原稿を書く", minutes: 25, done_at: null,
  })),
};
const noSteps = { ...task, id: "44444444-4444-4444-8444-444444444444", fm_task_steps: [] };
const profile = {
  user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
  morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
};

function api(db: Db) {
  const app = new Hono<AppEnv>().use("*", async (c, next) => {
    c.set("db", db);
    c.set("user", { userId, accessToken: "" });
    await next();
  }).route("/v1", plan).route("/v1", tasks);
  return (path: string, method: string, body: object) => app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, { TIME_ZONE: "Asia/Tokyo" });
}

function requestBody(init: RequestInit): unknown {
  if (typeof init.body !== "string") throw new Error("expected JSON request body");
  return JSON.parse(init.body) as unknown;
}

function planRequests(open: TaskWithSteps[], failingWrite?: string) {
  const writes: { path: string; method?: string; query: URLSearchParams; body: unknown }[] = [];
  const db = new Db("https://example.invalid", "", "", (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/rest/v1/", "");
    if (init.method === "GET") {
      const rows = path === "fm_tasks" ? open : path === "fm_profiles" ? [profile] : [{ day: date, level: "good", score: 80 }];
      return Promise.resolve(Response.json(rows));
    }
    writes.push({ path, method: init.method, query: searchParams, body: requestBody(init) });
    if (path === failingWrite) return Promise.resolve(new Response(null, { status: 500 }));
    return Promise.resolve(path === "rpc/fm_record_placements" ? new Response(null, { status: 204 }) : Response.json([]));
  });
  return { writes, today: (at = now) => api(db)("/v1/plan/today", "POST", { now: at, events: [], sleep: [] }) };
}

describe("POST /v1/plan/today の配置記録", () => {
  it("再計画ごとに実在する集中ステップの配置だけを1回にまとめ、確定済みの扱いをDBに委ねる", async () => {
    const { writes, today } = planRequests([task, noSteps]);
    for (const at of [now, "2026-12-07T02:00:00Z"]) {
      writes.length = 0;
      const response = await today(at);
      expect(response.status).toBe(200);
      const day: DayPlan = await response.json();
      const starts = day.blocks.filter((block) => block.kind === "focus" && block.taskId === taskId);
      expect(starts.map((block) => block.stepId)).toEqual(stepIds);
      expect(day.blocks.some((block) => block.taskId === noSteps.id)).toBe(true);
      const batches = writes.filter((call) => call.path === "rpc/fm_record_placements");
      expect(batches).toHaveLength(1);
      expect(batches[0]?.method).toBe("POST");
      expect(batches[0]?.body).toEqual({
        p_placements: starts.map((block) => ({
          plan_date: date, task_id: taskId, step_id: block.stepId, load: "heavy",
          placed_at: new Date(block.start).toISOString(),
        })),
      });
    }
  });

  it.each([
    { at: "2026-12-07T03:59:59+09:00", planDate: "2026-12-06" },
    { at: "2026-12-07T04:00:00+09:00", planDate: date },
  ])("集中ブロックが0件でも $at の計画日より前の pending だけを1回で missed にする", async ({ at, planDate }) => {
    const { writes, today } = planRequests([]);
    expect((await today(at)).status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ method: "PATCH", path: "fm_placements", body: { outcome: "missed" } });
    expect(writes[0]?.query.get("plan_date")).toBe(`lt.${planDate}`);
    expect(writes[0]?.query.get("outcome")).toBe("eq.pending");
  });

  it.each(["fm_placements", "rpc/fm_record_placements"])("%s の書き込みが失敗しても計画を返す", async (failing) => {
    const { writes, today } = planRequests([task], failing);
    const response = await today();
    expect(response.status).toBe(200);
    const day: DayPlan = await response.json();
    expect(day.blocks.filter((block) => block.kind === "focus").map((block) => block.stepId)).toEqual(stepIds);
    expect(writes.map((call) => call.path)).toEqual(expect.arrayContaining(["fm_placements", "rpc/fm_record_placements"]));
  });
});

afterEach(() => { vi.useRealTimers(); });

describe("PATCH /v1/steps/:id の配置記録", () => {
  it.each([
    { done: true, at: now, planDate: date },
    { done: false, at: "2026-12-07T03:59:59+09:00", planDate: "2026-12-06" },
    { done: false, at: "2026-12-07T04:00:00+09:00", planDate: date },
  ])("$at の done=$done をステップと配置にまとめて適用し、再送時もタスクを返す", async ({ done, at, planDate }) => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(at));
    const [step] = task.fm_task_steps;
    if (!step) throw new Error("fixture step missing");
    const doneAt = done ? new Date(at).toISOString() : null;
    const changed = { ...step, done_at: doneAt };
    const result = { ...task, fm_task_steps: [changed, ...task.fm_task_steps.slice(1)] };
    const updates: unknown[] = [];
    const db = new Db("https://example.invalid", "", "", (url, init) => {
      if (new URL(url).pathname === "/rest/v1/rpc/fm_set_step_done" && init.method === "POST") {
        updates.push(requestBody(init));
        return Promise.resolve(Response.json([changed]));
      }
      expect(init.method).toBe("GET");
      return Promise.resolve(Response.json([result]));
    });
    const patch = () => api(db)(`/v1/steps/${step.id}`, "PATCH", { done });
    for (const response of [await patch(), await patch()]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(result);
    }
    const expected = { p_step_id: step.id, p_done_at: doneAt, p_plan_date: planDate };
    expect(updates).toEqual([expected, expected]);
  });
});
