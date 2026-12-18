import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/auth";
import { buildCallVariables } from "../src/call-context";
import { buildDayPlan, type DayPlanInput } from "../src/day-plan";
import { Db } from "../src/db";
import { HttpError } from "../src/http";
import type { ProfileRow, TaskWithSteps } from "../src/models";
import { profile as profileRoutes } from "../src/routes/profile";

const profile: ProfileRow = {
  user_id: "00000000-0000-4000-8000-000000000001", display_name: "テスト", life_context: "",
  bedtime_minutes: 1440, wake_minutes: 450, morning_call_minutes: 480, evening_call_minutes: 1320,
  metric_sources: {}, onboarded_at: null,
};

function task(id: string, load: TaskWithSteps["load"]): TaskWithSteps {
  return {
    id, category_id: null, title: id, goal: "", due_at: null, load, status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null, decompose_failed: false, fm_task_phases: [], fm_task_steps: [],
  };
}

const base: DayPlanInput = {
  now: "2026-12-07T09:00:00+09:00", timeZone: "Asia/Tokyo", profile, events: [], sleep: [],
  tasks: [task("heavy", "heavy"), task("normal", "normal"), task("light", "light")],
};

async function noteFor(day: DayPlanInput) {
  const plan = await buildDayPlan(day);
  const { currentWindow, ...stored } = plan;
  const variables = buildCallVariables({
    kind: "morning", now: day.now, timeZone: day.timeZone, profile, plan: stored, currentWindow,
    tasks: day.tasks, categories: [], recentSummaries: [], memories: [], localMemories: [], taskWeights: [],
  });
  return { plan, note: variables.condition_note };
}

describe("軸ごとの段階を計画に効かせる", () => {
  it("今日の目安がないときは軸を計画にも応答にも載せない", async () => {
    const { plan } = await noteFor({ ...base, level: null, score: null, axes: { sleep: "low" } });
    expect(plan.hasConditionToday).toBe(false);
    expect(plan).not.toHaveProperty("axes");
    expect(plan.reasonKey).toBeUndefined();
  });

  it("睡眠が短めの日は、いつもどおりの段階でも重い作業を正午以降に置く", async () => {
    const { plan } = await noteFor({ ...base, level: "steady", score: 60, axes: { sleep: "low", recovery: "mid", schedule: "high" } });
    const heavy = plan.blocks.find((block) => block.kind === "focus" && block.taskId === "heavy");
    expect(heavy?.start).toBeGreaterThanOrEqual(Date.parse("2026-12-07T12:00:00+09:00"));
    expect(plan.reasonKey).toBe("sleep_heavy_later");
    expect(plan.axes).toEqual({ sleep: "low", recovery: "mid", schedule: "high" });
  });

  it("予定のゆとりがほぼない日は、集中の数を6回までにする", async () => {
    const many = Array.from({ length: 12 }, (_, index) => task(`task-${String(index).padStart(2, "0")}`, "normal"));
    const usual = await noteFor({ ...base, tasks: many, level: "good", score: 80, axes: { schedule: "mid" } });
    const packed = await noteFor({ ...base, tasks: many, level: "good", score: 80, axes: { schedule: "low" } });
    const count = (blocks: { kind: string }[]) => blocks.filter((block) => block.kind === "focus").length;
    expect(count(usual.plan.blocks)).toBeGreaterThan(6);
    expect(count(packed.plan.blocks)).toBe(6);
  });
});

describe("通話に渡す余裕の目安のメモ", () => {
  it.each([
    {
      label: "睡眠が短めの日",
      day: { level: "steady", score: 60, axes: { sleep: "low", recovery: "mid", schedule: "high" } },
      note: "今日の余裕の目安はいつもどおり。目安を下げているのは、睡眠がふだんより短めなこと。休憩を長めに取り、重い作業は後半に置く案にしてある（締切が48時間以内のものは動かしていない）。点数や測った値は口にせず、余裕の目安や理由も話さず、体調やその原因は断定しない。",
    },
    {
      label: "回復と予定が下げている日",
      day: { level: "low", score: 30, axes: { sleep: "mid", recovery: "low", schedule: "low" } },
      note: "今日の余裕の目安は低め。目安を下げているのは、心拍の記録からみた回復の傾向がふだんより低めなことと、予定がほぼ埋まっていること。休憩を長めに取り、重い作業は後半に置く案にしてある（締切が48時間以内のものは動かしていない）。予定が詰まっているので、集中の回数を少なめにしてある。点数や測った値は口にせず、余裕の目安や理由も話さず、体調やその原因は断定しない。",
    },
    {
      label: "睡眠が長めの日",
      day: { level: "good", score: 82, axes: { sleep: "high", recovery: "mid", schedule: "mid" } },
      note: "今日の余裕の目安は高め。目安を上げているのは、睡眠がふだんより長めなこと。点数や測った値は口にせず、余裕の目安や理由も話さず、体調やその原因は断定しない。",
    },
    {
      label: "どの軸も真ん中の日",
      day: { level: "steady", score: 62, axes: { sleep: "mid", recovery: null, schedule: "mid" } },
      note: "今日の余裕の目安はいつもどおり。点数や測った値は口にせず、余裕の目安や理由も話さず、体調やその原因は断定しない。",
    },
  ] satisfies { label: string; day: Pick<DayPlanInput, "level" | "score" | "axes">; note: string }[])("$label", async ({ day, note }) => {
    const result = await noteFor({ ...base, ...day });
    expect(result.note).toBe(note);
    expect(result.note.replace("締切が48時間以内", "")).not.toMatch(/[0-9０-９]/u);
    expect(result.note).not.toContain("ストレス");
  });
});

describe("PUT /v1/condition/:day", () => {
  function endpoint() {
    const writes: unknown[] = [];
    const fetcher = vi.fn((_url: string, init: RequestInit) => {
      if (typeof init.body !== "string") throw new Error("expected JSON body");
      const body = JSON.parse(init.body) as Record<string, unknown>;
      writes.push(body);
      return Promise.resolve(Response.json([{
        sleep_band: null, recovery_band: null, schedule_band: null, ...body, day: "2026-12-07",
      }]));
    });
    const db = new Db("https://example.invalid", "", "", fetcher);
    const app = new Hono<AppEnv>()
      .use(async (c, next) => { c.set("db", db); await next(); })
      .route("/v1", profileRoutes)
      .onError((error, c) => error instanceof HttpError ? c.json({ error: error.code }, error.status) : c.body(null, 500));
    const put = (body: object) => app.request("/v1/condition/2026-12-07", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { put, fetcher, writes };
  }
  const scores = { score: 58, level: "steady", sleepScore: 40, recoveryScore: null, scheduleScore: 80 };

  it("点数と軸ごとの段階を保存する", async () => {
    const { put, writes } = endpoint();
    const response = await put({ ...scores, sleepBand: "low", recoveryBand: null, scheduleBand: "high" });
    expect(response.status).toBe(200);
    expect(writes[0]).toMatchObject({ sleep_score: 40, sleep_band: "low", recovery_band: null, schedule_band: "high" });
  });

  it("段階を送らない以前のアプリの本文も受け付け、段階は空にする", async () => {
    const { put, writes } = endpoint();
    expect((await put(scores)).status).toBe(200);
    expect(writes[0]).toMatchObject({ sleep_band: null, recovery_band: null, schedule_band: null });
  });

  it.each([
    { label: "睡眠時間", change: { sleepMinutes: 380 } },
    { label: "HRV", change: { hrv: 42 } },
    { label: "安静時心拍", change: { restingHeartRate: 61 } },
    { label: "点数のない軸の段階", change: { recoveryBand: "low" } },
    { label: "知らない段階", change: { sleepBand: "short" } },
  ])("$label を含む本文は保存しない", async ({ change }) => {
    const { put, fetcher } = endpoint();
    expect((await put({ ...scores, ...change })).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
