import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../../src/auth";
import type { CallSlotContext } from "../../src/calls/call-slots";
import type { DayPlan } from "../../src/planning/day-plan";
import { Db } from "../../src/db";
import type { TaskWithSteps, TaskWithTree } from "../../src/models";
import { logPlacementFailure } from "../../src/upstream-log";
import { calls } from "../../src/routes/calls";
import { plan } from "../../src/routes/plan";
import { tasks } from "../../src/routes/tasks";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeNode, project, unsized } from "../tasks/fake-task-tree";
import { oldDayPlan } from "../old-build-models";
import { consented, taskRow } from "../tasks/task-tree-api";

vi.mock("../../src/upstream-log");

const now = "2026-12-07T08:30:00+09:00";
const date = "2026-12-07";
const userId = "00000000-0000-4000-8000-000000000001";
const taskId = "11111111-1111-4111-8111-111111111111";
const stepIds = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const task: TaskWithTree = {
  updated_at: now, fm_task_questions: [], fm_task_nodes: stepIds.map((id, position) => ({
    id, position, task_id: taskId, title: "原稿を書く", done_at: null, parent_id: null, done_criteria: null,
    is_action: true, origin: "ai", phase_key: null, ...unsized,
  })),
  id: taskId, title: "発表資料", goal: "原稿を共有する", source: "manual", status: "open", load: "heavy",
  due_at: null, category_id: null, created_at: now, completed_at: null, decompose_failed: false,
  fm_task_phases: [], fm_task_steps: stepIds.map((id, position) => ({
    id, position, task_id: taskId, title: "原稿を書く", minutes: 25, done_at: null,
  })),
};
const noSteps = { ...task, load: "light" as const, fm_task_nodes: undefined, id: "44444444-4444-4444-8444-444444444444", fm_task_steps: [] };
const profile = {
  user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 420,
  morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
};

function api(db: Db, scheduler = fakeScheduler()) {
  const app = new Hono<AppEnv>().use("*", async (c, next) => {
    c.set("db", db);
    c.set("user", { userId, accessToken: "" });
    await next();
  }).route("/v1", plan).route("/v1", tasks).route("/v1", calls);
  return (path: string, method: string, body: object) => app.request(path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }, { TIME_ZONE: "Asia/Tokyo", ...scheduler.bindings });
}

function requestBody(init: RequestInit): unknown {
  if (typeof init.body !== "string") throw new Error("expected JSON request body");
  return JSON.parse(init.body) as unknown;
}

describe("POST /v1/tasks の日時", () => {
  it.each([[true, true], [true, false], [false, true]])("開始指定 %s、同期可能 %s で、保存の成否を正しく返す", async (start, available) => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const scheduler = fakeScheduler();
    const writes: unknown[] = [];
    const created = { ...task, due_at: start ? null : at, planned_at: start ? at : null, decompose_failed: true };
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ choices: [{ message: { content: null } }] })));
    const db = new Db("https://example.invalid", "", "", (url, init) => {
      if (init.method === "GET") {
        if (new URL(url).searchParams.get("select") !== "planned_at") return Promise.resolve(Response.json([created]));
        return Promise.resolve(available ? Response.json([{ planned_at: at }]) : new Response(null, { status: 503 }));
      }
      if (new URL(url).pathname.endsWith("/rpc/fm_create_open_task")) {
        writes.push(requestBody(init));
        return Promise.resolve(Response.json(created.id));
      }
      throw new Error("登録時に別の書き込みがあった");
    });
    const when = start ? { plannedAt: at } : { dueAt: at };
    const response = await api(db, scheduler)("/v1/tasks", "POST", { title: task.title, ...when });
    expect(response.status).toBe(201);
    expect(writes).toMatchObject([{ p_task: { title: task.title, due_at: start ? null : at } }]);
    if (start) expect(writes[0]).toHaveProperty("p_task.planned_at", at);
    else expect(writes[0]).not.toHaveProperty("p_task.planned_at");
    expect(scheduler.agreed).toEqual(start && available ? [[Date.parse(at)]] : []);
  });

  it("開始時刻の形式が不正なら保存しない", async () => {
    const db = new Db("https://example.invalid", "", "", () => { throw new Error("unexpected write"); });
    expect((await api(db)("/v1/tasks", "POST", { title: task.title, plannedAt: "13時" })).status).toBe(400);
  });
});

function planRequests(open: TaskWithSteps[], options: {
  failingWrite?: string; dayProfile?: typeof profile; lowRecovery?: boolean;
  actuals?: { task_kind: string; estimated_minutes: number; actual_seconds: number }[];
} = {}) {
  const reads: { path: string; query: URLSearchParams }[] = [];
  const writes: { path: string; method?: string; query: URLSearchParams; body: unknown }[] = [];
  const db = new Db("https://example.invalid", "", "", (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/rest/v1/", "");
    if (init.method === "GET") {
      reads.push({ path, query: searchParams });
      const rows = path === "fm_tasks" ? open : path === "fm_profiles" ? [options.dayProfile ?? profile]
        : path === "fm_condition_daily" ? [{ day: date, level: "good", score: 80,
          ...(options.lowRecovery ? { recovery_band: "low" } : {}) }] : [];
      return Promise.resolve(Response.json(rows));
    }
    if (path === "rpc/fm_action_actuals") return Promise.resolve(Response.json(options.actuals ?? []));
    writes.push({ path, method: init.method, query: searchParams, body: requestBody(init) });
    if (path === "fm_calls") return Promise.resolve(Response.json([{
      id: crypto.randomUUID(), kind: "morning", conversation_id: null, started_at: now, ended_at: null, summary: "",
    }]));
    if (path === options.failingWrite) return Promise.resolve(new Response(null, { status: 500 }));
    return Promise.resolve(path === "rpc/fm_record_day_decision" ? new Response(null, { status: 204 }) : Response.json([]));
  });
  const request = api(db);
  return { reads, writes, request, today: (at = now, fields: object = {}) => request("/v1/plan/today", "POST", { now: at, events: [], sleep: [], ...fields }) };
}

it("一時的な配慮は今回の計画だけに使い、日次の段階と重ねて抑えない", async () => {
  const loads = async (daily: boolean, temporary: boolean, missing = false) => {
    const q = planRequests([task], { lowRecovery: daily });
    const response = await q.today(now, { rest: "usual", easeForNow: temporary, omitCondition: missing });
    expect(response.status).toBe(200);
    const result = await response.json<DayPlan>();
    expect(q.writes.some(row => row.path === "fm_condition_daily")).toBe(false);
    expect(JSON.stringify([q.writes, result])).not.toContain("easeForNow");
    expect(result.hasConditionToday).toBe(!missing);
    return result.decision.limitMinutes;
  };
  const regular = await loads(false, false);
  const one = await loads(false, true);
  expect(one).toBeLessThan(regular);
  expect(await loads(true, true)).toBe(one);
  expect(await loads(true, false)).toBe(one);
  expect(await loads(false, true, true)).toBe(one);
  expect(await loads(false, false)).toBe(regular);
  expect((await planRequests([task]).today(now, { easeForNow: 45 })).status).toBe(400);
});

it("当日が欠測に変わった端末の計画では古い余力を使わず、ほかの端末の記録を消さない", async () => {
  const missing = planRequests([task]);
  const day = await (await missing.today(now, { omitCondition: true })).json<DayPlan>();
  expect(day.hasConditionToday).toBe(false);
  expect(missing.reads.concat(missing.writes).some(row => row.path === "fm_condition_daily")).toBe(false);
  const original = await (await planRequests([task]).today()).json<DayPlan>();
  expect(original.hasConditionToday).toBe(true);
  expect(original.level).toBe("good");
});

describe("POST /v1/calls の端末で確かめる空き", () => {
  const at = (time: string, day = date) => `${day}T${time}:00+09:00`;
  const tomorrow = "2026-12-08";
  const next = (time: string) => at(time, tomorrow);
  const range = (start: string, end: string) => ({ start, end });
  const overlaps = (day: CallSlotContext["days"][number], start: string, end: string) =>
    day.free.some(window => window.start < end && start < window.end);

  it("計画と同じ空きから集中と休憩を引き、題名・体調・点数を渡さない。明日も合意済みの一歩を除く", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ token: "" })));
    const { request, today } = planRequests([{ ...task, load: "normal", planned_at: at("10:00") }, { ...noSteps, planned_at: next("15:30") }]);
    const fixed = range(at("09:00"), at("09:45"));
    const blocked = range(at("14:00"), at("15:00"));
    const fields = {
      prepMinutes: 30, easeToday: true, meals: { lunch: 720 },
      events: [{ ...fixed, title: "架空の会議" }, { ...blocked, title: "架空の用事", noTaskOnly: true }],
      sleep: [{ date, start: at("00:21"), end: at("07:11") }],
      future: { through: "2026-12-09", busy: [
        { ...range(next("13:00"), next("14:00")), noTaskOnly: true },
        { ...range(next("17:00"), next("18:00")), title: "架空の予定" },
      ] },
    };
    const response = await request("/v1/calls", "POST", { now, kind: "morning", ...fields });
    expect(response.status).toBe(201);
    const { slotContext, variables } = await response.json<{ slotContext: CallSlotContext; variables: object }>();
    const plan = await (await today(now, fields)).json<DayPlan>();
    expect(plan).not.toHaveProperty("slotContext");
    expect(variables).not.toHaveProperty("slotContext");
    expect(slotContext.timeZone).toBe("Asia/Tokyo");
    expect(slotContext.days).toHaveLength(2);
    const [day, later] = slotContext.days;
    if (!day || !later) throw new Error("計画日が足りない");
    const focuses = plan.blocks.filter(block => block.kind === "focus");
    expect(day.focus.map(({ start, end }) => [Date.parse(start), Date.parse(end)])).toEqual(focuses.map(b => [b.start, b.end]));
    expect(day.focus).toContainEqual(range(at("10:00"), at("10:25")));
    expect(day).toMatchObject({
      start: at("04:00"), end: next("04:00"), remainingFocusBlocks: Math.floor((plan.decision.limitMinutes - plan.decision.usedMinutes) / 25),
      bedtimeAt: plan.bedtimeAt, blockMinutes: 25, breakMinutes: 10,
      busy: [{ ...fixed, noTaskOnly: false }, { ...blocked, noTaskOnly: true }],
    });
    expect(day.free.length).toBeGreaterThan(0);
    for (const { start, end } of day.free) {
      expect(start >= now && start < end && end <= plan.windDownAt).toBe(true);
      expect(Date.parse(end) - Date.parse(start)).toBeGreaterThanOrEqual(25 * 60_000);
      expect(plan.blocks.some(block => block.start < Date.parse(end) && Date.parse(start) < block.end)).toBe(false);
    }
    expect(overlaps(day, at("08:30"), fixed.end)).toBe(false);
    expect(overlaps(day, at("12:00"), at("12:30"))).toBe(false);
    expect(overlaps(day, blocked.start, blocked.end)).toBe(false);
    expect(later.focus).toEqual([range(next("15:30"), next("15:55"))]);
    expect(later.remainingFocusBlocks).toBe(8);
    expect(overlaps(later, next("13:00"), next("14:00"))).toBe(false);
    expect(overlaps(later, next("15:30"), next("15:55"))).toBe(false);
    expect(later.free).toContainEqual(range(next("15:55"), next("16:30")));
    expect(overlaps(later, next("16:30"), next("18:00"))).toBe(false);
    expect(Object.keys(slotContext).sort()).toEqual(["days", "timeZone"]);
    for (const entry of slotContext.days) {
      expect(Object.keys(entry).sort()).toEqual(["bedtimeAt", "blockMinutes", "breakMinutes", "busy", "end", "focus", "free", "remainingFocusBlocks", "start"]);
      for (const window of [...entry.free, ...entry.focus]) expect(Object.keys(window).sort()).toEqual(["end", "start"]);
      for (const window of entry.busy) expect(Object.keys(window).sort()).toEqual(["end", "noTaskOnly", "start"]);
    }
    expect(JSON.stringify(slotContext)).not.toMatch(/架空|発表資料|原稿|00:21|07:11|score|level|sleep/u);
  });

  it("明日の入力がなければ今日だけを返し、集中は上限から差し引く", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ token: "" })));
    const open = Array.from({ length: 5 }, () => ({ ...noSteps, id: crypto.randomUUID(), due_at: at("18:00") }));
    const { request } = planRequests(open);
    const response = await request("/v1/calls", "POST", { now, kind: "manual", events: [], easeToday: true });
    expect(response.status).toBe(201);
    const { slotContext } = await response.json<{ slotContext: CallSlotContext }>();
    expect(slotContext.days).toHaveLength(1);
    expect(slotContext.days[0]?.focus).toHaveLength(5);
    expect(slotContext.days[0]?.remainingFocusBlocks).toBe(2);
  });
});

describe("POST /v1/plan/today の食事と支度", () => {
  const morning = "2026-12-07T08:00:00+09:00";
  const event = { start: "2026-12-07T09:00:00+09:00", end: "2026-12-07T10:00:00+09:00", title: "予定" };
  const events = [event];

  async function readPlan(request: Response | Promise<Response>): Promise<DayPlan> {
    const response = await request;
    expect(response.status).toBe(200);
    return response.json();
  }

  it("食事と支度を省いた旧版でも、予定前の余白を守って一歩を予定後にまとめる", async () => {
    const { today } = planRequests([noSteps]);
    expect(oldDayPlan.parse(await readPlan(today(morning, { events })))).toEqual({
      date, level: "good", hasConditionToday: true, events, actionCount: 1,
      nextAction: { taskId: noSteps.id, nodeId: noSteps.id, title: noSteps.title, start: Date.parse("2026-12-07T10:10:00+09:00") },
      blocks: [
        { kind: "focus", start: Date.parse("2026-12-07T10:10:00+09:00"), end: Date.parse("2026-12-07T10:35:00+09:00"),
          taskId: noSteps.id, stepId: noSteps.id, title: noSteps.title },
      ],
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", sleepDebtMinutes: 0,
      pacing: { eased: false, maxFocusBlocks: 9, breakMinutes: 10, longBreakMinutes: 10, longBreakEvery: 2 },
    });
  });

  it.each([
    ["breakfast", 20], ["lunch", 30], ["dinner", 45],
  ] as const)("8:35 に指定した %s の間に集中を置かない", async (kind, minutes) => {
    const { today } = planRequests([noSteps]);
    const mealStart = Date.parse("2026-12-07T08:35:00+09:00");
    const plan = await readPlan(today(morning, { events, meals: { [kind]: 8 * 60 + 35 } }));
    const focus = plan.blocks.filter((block) => block.kind === "focus");
    expect(plan.actionCount).toBe(1);
    expect(focus.reduce((sum, b) => sum + b.end - b.start, 0)).toBe(25 * 60_000);
    expect(focus.every((block) => block.end <= mealStart || block.start >= mealStart + minutes * 60_000)).toBe(true);
  });

  it("9時の予定に支度を60分指定すると、8時から9時の集中は予定後に移る", async () => {
    const { today } = planRequests([noSteps]);
    const plan = await readPlan(today(morning, { events, prepMinutes: 60 }));
    expect(plan.blocks.filter((block) => block.kind === "focus").map((block) => block.start))
      .toEqual([Date.parse(event.end) + 10 * 60_000]);
  });

  it("予定のない日は支度を180分指定しても同じ計画を返す", async () => {
    const { today } = planRequests([noSteps]);
    const usual = await readPlan(today(morning));
    expect(usual.blocks.some((block) => block.kind === "focus")).toBe(true);
    expect(await readPlan(today(morning, { prepMinutes: 180 }))).toEqual(usual);
  });

  it("明日9時の予定から逆算する就寝時刻にも支度の分数を反映する", async () => {
    const { today } = planRequests([]);
    const events = [{ start: "2026-12-08T09:00:00+09:00", end: "2026-12-08T10:00:00+09:00", title: "予定" }];
    const usual = await readPlan(today(morning, { events }));
    expect(usual.bedtimeAt).toBe("2026-12-08T00:00:00+09:00");
    const plan = await readPlan(today(morning, { events, prepMinutes: 180 }));
    expect(plan.bedtimeAt).toBe("2026-12-07T22:15:00+09:00");
  });

  it("東京の0時は前の計画日の続きとして、その夜の夕食が終わる0:45まで集中を待つ", async () => {
    const { today } = planRequests([noSteps], { dayProfile: { ...profile, wake_minutes: 720, bedtime_minutes: 1680 } });
    const midnight = "2026-12-07T15:00:00Z";
    const usual = await readPlan(today(midnight, { meals: { dinner: 19 * 60 } }));
    expect(usual.blocks[0]?.start).toBe(Date.parse("2026-12-08T00:00:00+09:00"));
    const plan = await readPlan(today(midnight, { meals: { dinner: 0 } }));
    expect(plan.date).toBe(date);
    expect(plan.blocks.filter((block) => block.kind === "focus").map((block) => block.start))
      .toEqual([Date.parse("2026-12-08T00:45:00+09:00")]);
  });

  it.each([
    { meals: { breakfast: -1 } }, { meals: { lunch: 1440 } }, { meals: { dinner: 12.5 } },
    { prepMinutes: -1 }, { prepMinutes: 181 }, { prepMinutes: 0.5 },
  ])("範囲外または整数でない指定 %j は400になる", async (fields) => {
    const { today } = planRequests([]);
    expect((await today(morning, fields)).status).toBe(400);
  });
});

describe("POST /v1/plan/today の配置記録", () => {
  it("未完了の木の順に配置と強調を決め、古い投影の分数・順番・見積もりを使わない", async () => {
    const [a, b] = task.fm_task_nodes;
    if (!a || !b) throw new Error("行動が不足");
    const goal = { ...a, id: crypto.randomUUID(), is_action: false, title: "構成" };
    const tree = {
      ...task, due_at: "2026-12-07T18:00:00+09:00", estimate_minutes: 123, fm_task_steps: task.fm_task_steps.map(step => ({ ...step, minutes: 3 })),
      fm_task_nodes: [
        { ...a, title: "仕上げる", position: 1 },
        { ...b, title: "見出しを書く", position: 10, parent_id: goal.id },
        { ...b, id: crypto.randomUUID(), done_at: now, position: 1, parent_id: goal.id }, goal,
      ],
    };
    const { today, reads, writes } = planRequests([tree]);
    const day = await (await today()).json<DayPlan>();
    const focus = day.blocks.filter(block => block.kind === "focus");
    expect(focus.map(block => block.stepId)).toEqual([b.id, a.id]);
    expect(focus.map(block => block.end - block.start)).toEqual([1_500_000, 1_500_000]);
    expect(day.actionCount).toBe(2);
    expect(day.nextAction).toEqual({ taskId, nodeId: b.id, start: focus[0]?.start, title: "見出しを書く" });
    const query = reads.find(r => r.path === "fm_tasks")?.query;
    expect(query?.get("select")).toContain("fm_task_nodes(");
    expect(query?.get("select")).toContain("fm_task_steps(id,title,position,phase_id,done_at)");
    expect(query?.get("select")).not.toMatch(/estimate|started_at|elapsed|criteria/u);
    expect(query?.get("fm_task_nodes.archived_at")).toBe("is.null");
    expect(writes.find(w => w.path === "rpc/fm_record_day_decision")?.body).toMatchObject({
      p_placements: [{ step_id: b.id }, { step_id: a.id }],
    });
    for (const nodes of [[], [{ ...a, done_at: now }]]) {
      const finished = { ...tree, fm_task_nodes: nodes };
      const empty = await (await planRequests([finished]).today()).json<DayPlan>();
      expect(empty).toMatchObject({ actionCount: 0, nextAction: null, blocks: [] });
    }
  });

  it.each([true, false])("補正した分数と本人の5分を計画・通話・MCP用の保存で共有し、場所の保存は同意に従う（同意 %s）", async allowed => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ token: "" })));
    const day = "2026-12-07T09:00:00+09:00";
    const source = taskRow({ due_at: "2026-12-07T16:00:00+09:00", kind: "report", updated_at: now });
    const first = fakeNode(source, "本文", { minutes: 32, minutes_source: "llm", ai_assist: "prep" });
    const last = fakeNode(source, "返信", { minutes: 5, minutes_source: "stated" });
    project(source);
    const { request, today, writes } = planRequests([source], {
      dayProfile: allowed ? { ...profile, ...consented } : profile,
      actuals: [{ task_kind: "report", estimated_minutes: 20, actual_seconds: 2400 }],
    });
    const fields = {
      rest: "usual", easeToday: true, dayStart: "2026-12-07T07:30:00+09:00",
      places: [{ kind: "work", name: "架空の部屋", start: day, end: "2026-12-07T12:00:00+09:00" }],
      future: { through: "2026-12-08", busy: [] },
    };
    const result = await (await today(day, fields)).json<DayPlan>();
    expect(result.pacing.eased).toBe(false);
    expect(result.decision.next).toMatchObject({ kind: "start", block: { actionId: first.id, end: Date.parse(day) + 40 * 60_000 } });
    expect(result.spread?.[0]).toMatchObject({ remainingMinutes: 45, days: [{ date, actionCount: 2, minutes: 45 }] });
    const call = await request("/v1/calls", "POST", { now: day, kind: "morning", events: [], ...fields });
    expect(call.status).toBe(201);
    const spoken = await call.json<{ decision: DayPlan["decision"]; slotContext: CallSlotContext; variables: { proposed_plan: string } }>();
    expect(spoken.decision).toEqual(result.decision);
    expect(spoken.slotContext.days[0]?.blockMinutes).toBe(40);
    expect(spoken.variables.proposed_plan).toContain("本文」（40分）");
    const plans = writes.filter(w => w.path === "rpc/fm_record_day_decision").map(w => w.body);
    expect(plans).toHaveLength(2);
    expect(plans[0]).toEqual(plans[1]);
    const location = allowed ? { place_kind: "work" } : {};
    if (!allowed) expect(JSON.stringify(plans)).not.toContain("place_kind");
    expect(plans[0]).toMatchObject({
      p_placements: [
        { step_id: first.id, planned_minutes: 40, ...location },
        { step_id: last.id, planned_minutes: 5, ...location },
      ],
      p_outlooks: [{ remaining_minutes: 45, today_minutes: 45, estimated: false, remaining_actions: 2 }],
    });
    expect(JSON.stringify(plans)).not.toMatch(/架空の部屋|place_name|easeToday|rest|dayStart|tiredAt|lighterUntil|declined|sleep|score/u);
  });

  it("再計画ごとに実在する集中ステップの配置だけを1回にまとめ、確定済みの扱いをDBに委ねる", async () => {
    const { writes, today } = planRequests([{ ...task, due_at: "2026-12-07T19:00:00+09:00" }, noSteps]);
    for (const at of [now, "2026-12-07T02:00:00Z"]) {
      writes.length = 0;
      const response = await today(at);
      expect(response.status).toBe(200);
      const day: DayPlan = await response.json();
      const starts = day.blocks.filter((block) => block.kind === "focus" && block.taskId === taskId);
      expect([...new Set(starts.map((block) => block.stepId))]).toEqual(stepIds);
      expect(starts.reduce((sum, b) => sum + b.end - b.start, 0)).toBe(50 * 60_000);
      expect(day.blocks.some((block) => block.taskId === noSteps.id)).toBe(true);
      const batches = writes.filter((call) => call.path === "rpc/fm_record_day_decision");
      expect(batches).toHaveLength(1);
      expect(batches[0]?.method).toBe("POST");
      expect(batches[0]?.body).toEqual({
        p_plan_date: date,
        p_now: at, p_assignments: null,
        p_outlooks: [{ task_id: taskId, task_updated_at: now, remaining_actions: 2, remaining_minutes: 50, today_minutes: 50,
          shortage_minutes: 0, outlook: "ok", estimated: true, start_by: date, start_state: "today" }],
        p_placements: starts.map((block, i) => ({
          task_id: taskId, step_id: block.stepId, load: "heavy", part_index: starts.slice(0, i + 1).filter(b => b.stepId === block.stepId).length,
          planned_minutes: (block.end - block.start) / 60_000, agreed: false,
          placed_at: new Date(block.start).toISOString(),
        })),
      });
    }
  });

  it.each([
    { at: "2026-12-07T03:59:59+09:00", planDate: "2026-12-06" },
    { at: "2026-12-07T04:00:00+09:00", planDate: date },
  ])("$at の空の再計画を記録し、以前の案は missed にしない", async ({ at, planDate }) => {
    const { writes, today } = planRequests([]);
    expect((await today(at)).status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes.some(call => call.method === "PATCH")).toBe(false);
    expect(writes.find((call) => call.path === "rpc/fm_record_day_decision")).toMatchObject({
      method: "POST", body: { p_plan_date: planDate, p_now: at, p_placements: [] },
    });
  });

  it("配置の書き込みに失敗したら placement_record_failed だけを記録して計画を返す", async () => {
    const path = "rpc/fm_record_day_decision";
    const { writes, today } = planRequests([{ ...task, due_at: "2026-12-07T18:00:00+09:00" }], { failingWrite: path });
    const response = await today();
    expect(response.status).toBe(200);
    const day: DayPlan = await response.json();
    expect(day.blocks.filter((block) => block.kind === "focus").map((block) => block.stepId)).toEqual(stepIds);
    expect(writes.map((call) => call.path)).toEqual([path]);
    expect(vi.mocked(logPlacementFailure).mock.calls).toEqual([["placement_record_failed"]]);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.mocked(logPlacementFailure).mockClear();
});

describe("PATCH /v1/tasks/:id の配置記録", () => {
  it("取り消しはタスクを一度だけ開き直し、復元された一歩を読み直す", async () => {
    const updates: unknown[] = [];
    const db = new Db("https://example.invalid", "", "", (url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (init.method === "GET" && searchParams.get("id") && !updates.length) {
        return Promise.resolve(Response.json([{ ...task, status: "done", completed_at: now }]));
      }
      if (init.method !== "GET") updates.push([init.method, pathname, searchParams.get("id"), requestBody(init)]);
      return Promise.resolve(Response.json(searchParams.get("id") ? [task] : []));
    });
    const response = await api(db)(`/v1/tasks/${taskId}`, "PATCH", { status: "open" });
    expect(updates).toEqual([["PATCH", "/rest/v1/fm_tasks", `eq.${taskId}`, { status: "open", completed_at: null }]]);
    expect(await response.json()).toEqual(task);
  });

  it.each([["03:59", "2026-12-06"], ["04:00", date]])("%s の計画日とタスクの完了・編集を1回でDBに渡す", async (time, day) => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(date + "T" + time + ":00+09:00"));
    const fields = { title: "仕上げ", category_id: null, due_at: null, goal: "共有する", load: "light" };
    const result = { ...task, ...fields, status: "done", completed_at: now };
    const writes: unknown[] = [];
    const db = new Db("https://example.invalid", "", "", (url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (init.method === "GET" && searchParams.get("select") === "planned_at") return Promise.resolve(Response.json([]));
      if (init.method === "GET" && searchParams.get("select") === "status") {
        expect(searchParams.get("status")).toBe("in.(open,inbox)");
        return Promise.resolve(Response.json([]));
      }
      if (init.method === "GET") {
        expect(pathname).toBe("/rest/v1/fm_tasks");
        expect(searchParams.get("id")).toBe(`eq.${taskId}`);
        return Promise.resolve(Response.json([result]));
      }
      writes.push({ pathname, method: init.method, body: requestBody(init) });
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    const response = await api(db)(`/v1/tasks/${taskId}`, "PATCH", {
      status: "done", title: fields.title, categoryId: null, dueAt: null, goal: fields.goal, load: fields.load,
    });
    expect(writes).toEqual([{
      pathname: "/rest/v1/rpc/fm_complete_task", method: "POST", body: { p_task_id: taskId, p_patch: { ...fields, plan_date: day } },
    }]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
  });
});

describe("PATCH /v1/steps/:id の配置記録", () => {
  it("開始時刻を決めたタスクの最後の一歩を完了すると催促を外し、戻すと置き直す", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(now));
    const planned_at = "2026-12-07T10:00:00+09:00";
    const scheduler = fakeScheduler();
    const [step] = task.fm_task_steps;
    if (!step) throw new Error("fixture step missing");
    const current = { ...task, planned_at, fm_task_steps: [step] };
    const db = new Db("https://example.invalid", "", "", (url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/rpc/fm_set_step_done")) {
        current.fm_task_steps = [{ ...step, done_at: current.status === "open" ? now : null }];
        return Promise.resolve(Response.json(current.fm_task_steps));
      }
      if (init.method === "PATCH") Object.assign(current, requestBody(init));
      if (searchParams.get("select") === "planned_at" && searchParams.get("status") === "eq.open") {
        return Promise.resolve(Response.json(current.status === "open" ? [{ planned_at }] : []));
      }
      if (searchParams.get("status") === "in.(open,inbox)" && current.status === "done") return Promise.resolve(Response.json([]));
      return Promise.resolve(Response.json([current]));
    });
    const patch = (done: boolean) => api(db, scheduler)(`/v1/steps/${step.id}`, "PATCH", { done });
    expect(await (await patch(true)).json()).toMatchObject({ status: "done", planned_at });
    expect(await (await patch(false)).json()).toMatchObject({ status: "open", planned_at });
    expect(scheduler.agreed).toEqual([[], [Date.parse(planned_at)]]);
  });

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

  it("最後のステップが完了したときはタスクの状態だけを同期し、別の日の配置を取り下げない", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(now));
    const doneAt = new Date(now).toISOString();
    const [step] = task.fm_task_steps;
    if (!step) throw new Error("fixture step missing");
    const changed = { ...step, done_at: doneAt };
    let result: TaskWithSteps = { ...task, fm_task_steps: [changed] };
    const writes: unknown[] = [];
    const db = new Db("https://example.invalid", "", "", (url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (init.method === "GET" && searchParams.get("status") === "in.(open,inbox)") return Promise.resolve(Response.json([]));
      if (init.method === "GET") return Promise.resolve(Response.json([result]));
      writes.push({ pathname, method: init.method, body: requestBody(init) });
      if (pathname.endsWith("/rpc/fm_set_step_done")) return Promise.resolve(Response.json([changed]));
      result = { ...result, status: "done", completed_at: doneAt };
      return Promise.resolve(Response.json([result]));
    });
    const response = await api(db)(`/v1/steps/${step.id}`, "PATCH", { done: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(writes).toEqual([
      { pathname: "/rest/v1/rpc/fm_set_step_done", method: "POST", body: { p_step_id: step.id, p_done_at: doneAt, p_plan_date: date } },
      { pathname: "/rest/v1/fm_tasks", method: "PATCH", body: { status: "done", completed_at: doneAt } },
    ]);
  });
});

describe("POST /v1/plan/today の抑える日と先の予定", () => {
  const phaseId = "55555555-5555-4555-8555-555555555555";
  const dated = { ...task, due_at: "2026-12-14T18:00:00+09:00" };
  it("0.2.0 の14日先までの入力で、旧投影の分数は使わずサイズ未設定の木の行動ごとに25分で配る", async () => {
    const migrated = taskRow({ created_at: now, due_at: "2026-12-09T09:00:00Z", title: "配布物" });
    const goal = fakeNode(migrated, "構成", { is_action: false, phase_key: "outline", done_criteria: "構成が決まる" });
    fakeNode(migrated, "題名を決める", { parent_id: goal.id, done_at: now });
    const first = fakeNode(migrated, "見出しを決める", { parent_id: goal.id });
    fakeNode(migrated, "図を選ぶ", { parent_id: goal.id });
    fakeNode(migrated, "体裁を整える", { parent_id: goal.id });
    migrated.fm_task_phases.push({
      id: goal.id, task_id: migrated.id, phase_key: "outline", title: goal.title, todo: "構成が決まる",
      minutes: 55, base_minutes: 55, load: "normal", position: 0, skipped: false,
    });
    project(migrated);
    migrated.fm_task_steps.slice(1).forEach((step, i) => { step.minutes = (i + 1) * 5; });
    expect(migrated.fm_task_steps.map(step => step.minutes)).toEqual([25, 5, 10, 15]);
    const { request } = planRequests([migrated, dated]);
    const response = await request("/v1/plan/today", "POST", {
      now: "2026-12-07T00:00:00Z", easeToday: true,
      events: [{ start: "2026-12-07T03:00:00Z", end: "2026-12-07T04:00:00Z" }],
      future: { through: "2026-12-21", busy: [
        { start: "2026-12-08T00:00:00Z", end: "2026-12-08T01:00:00Z" },
        { start: "2026-12-09T02:00:00Z", end: "2026-12-09T03:00:00Z", noTaskOnly: true },
      ] },
    });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    const old = oldDayPlan.parse(body);
    expect(old).toEqual({
      date, level: "good", hasConditionToday: true, actionCount: 2,
      nextAction: { taskId: migrated.id, nodeId: first.id, title: first.title, start: 1796601600000 },
      windDownAt: "2026-12-07T23:00:00+09:00", bedtimeAt: "2026-12-08T00:00:00+09:00", sleepDebtMinutes: 0,
      pacing: { eased: true, maxFocusBlocks: 7, breakMinutes: 10, longBreakMinutes: 10, longBreakEvery: 2 },
      events: [{ start: "2026-12-07T03:00:00Z", end: "2026-12-07T04:00:00Z", title: "" }],
      blocks: [
        { kind: "focus", start: 1796601600000, end: 1796603100000, taskId: migrated.id, stepId: first.id, title: first.title },
        { kind: "focus", start: 1796603100000, end: 1796604600000, taskId, stepId: stepIds[0], title: "原稿を書く" },
        { kind: "break", start: 1796604600000, end: 1796605200000, title: "休憩" },
      ],
      spread: [
        { taskId: migrated.id, dueAt: migrated.due_at, remainingMinutes: 75, unplacedMinutes: 0, horizonComplete: true,
          remainingActions: 3, todayActions: 1, unplacedActions: 0,
          days: [date, "2026-12-08", "2026-12-09"].map(d => ({ date: d, minutes: 25, actionCount: 1 })) },
        { taskId, dueAt: dated.due_at, remainingMinutes: 50, unplacedMinutes: 0, horizonComplete: true,
          remainingActions: 2, todayActions: 1, unplacedActions: 0,
          days: [{ date, minutes: 25, actionCount: 1 }, { date: "2026-12-08", minutes: 25, actionCount: 1 }] },
      ],
    });
  });

  it("朝の通話だけでも当日の配置と先の配分を記録する", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ token: "" })));
    const { request, writes } = planRequests([dated]);
    const future = { through: "2026-12-14", busy: [] };
    expect((await request("/v1/calls", "POST", { now, kind: "morning", events: [], sleep: [], future })).status).toBe(201);
    const saved = writes.find((write) => write.path === "rpc/fm_record_day_decision")?.body;
    expect(saved).toHaveProperty("p_placements.0.task_id", taskId);
    expect(saved).toHaveProperty("p_assignments.0.task_id", taskId);
    expect(saved).toHaveProperty("p_assignments.0.action_count", 1);
    expect(saved).toHaveProperty("p_assignments.length", 1);
    expect(saved).toHaveProperty("p_assignments.0.plan_date", "2026-12-08");
    expect(saved).toHaveProperty("p_assignments.0.minutes", 25);
    expect(saved).toHaveProperty("p_assignments.0.actions.length", 1);
    expect(saved).toHaveProperty("p_assignments.0.actions.0.action_id", stepIds[1]);
    expect(saved).toHaveProperty("p_outlooks.0.remaining_minutes", 50);
  });

  const phased: TaskWithSteps = {
    ...task, load: "heavy",
    fm_task_phases: [{
      id: phaseId, task_id: taskId, phase_key: "outline", title: "構成", todo: "", minutes: 50, base_minutes: 50,
      load: "light", position: 0, skipped: false,
    }],
    fm_task_steps: task.fm_task_steps.map((step) => ({ ...step, phase_id: phaseId })),
  };

  async function planOf(request: Response | Promise<Response>): Promise<DayPlan> {
    const response = await request;
    expect(response.status).toBe(200);
    return response.json();
  }

  it("easeToday を pacing に返し、上限を分数で抑える。印も理由も保存しない", async () => {
    const { today, writes } = planRequests([task, noSteps]);
    const body = await planOf(today(now, { easeToday: true }));
    expect(body.decision.limitMinutes).toBe(180);
    expect(body.pacing).toEqual({ eased: true, maxFocusBlocks: 7, breakMinutes: 10, longBreakMinutes: 10, longBreakEvery: 2 });
    expect(body).not.toHaveProperty("spread");
    expect(JSON.stringify(writes)).not.toMatch(/easeToday|eased/);
  });

  it("future の生活ブロックと題名なしの予定を通し、当日の配置と先の日の配分をまとめて保存する", async () => {
    const { today, writes } = planRequests([dated]);
    const body = await planOf(today(now, {
      future: { through: "2026-12-20", busy: [
        { start: "2026-12-08T09:00:00+09:00", end: "2026-12-08T12:00:00+09:00", noTaskOnly: true },
        { start: "2026-12-09T13:00:00+09:00", end: "2026-12-09T14:00:00+09:00" },
      ] },
    }));
    expect(body.spread).toEqual([expect.objectContaining({ taskId, unplacedActions: 0, remainingActions: 2, todayActions: 1, unplacedMinutes: 0, remainingMinutes: 50, horizonComplete: true })]);
    expect(body.spread?.[0]?.days.reduce((sum, day) => sum + day.minutes, 0)).toBe(50);
    expect(body).not.toHaveProperty("assignments");
    expect(body).not.toHaveProperty("selectedRemainingMinutes");
    const days = body.spread?.[0]?.days.filter((day) => day.date > date);
    expect(days?.length).toBeGreaterThan(0);
    expect(writes.find((write) => write.path === "rpc/fm_record_day_decision")?.body).toEqual({
      p_plan_date: date, p_now: now, p_placements: body.blocks.filter((item) => item.kind === "focus").map((item) => ({
        task_id: taskId, step_id: item.stepId, load: "heavy", placed_at: new Date(item.start).toISOString(),
        planned_minutes: 25, part_index: 1, agreed: false,
      })),
      p_outlooks: [{ task_id: taskId, task_updated_at: now, remaining_actions: 2, remaining_minutes: 50, today_minutes: 25,
        shortage_minutes: 0, outlook: "ok", estimated: true, start_by: "2026-12-14", start_state: "ahead" }],
      p_assignments: days?.map((day) => ({ task_id: taskId, plan_date: day.date, action_count: day.actionCount, minutes: day.minutes,
        actions: [{ action_id: stepIds[1], starts_at: "2026-12-07T23:35:00.000Z" }],
      })),
    });
  });

  it.each([
    ["日付でない through", { through: "来週", busy: [] }],
    ["501件の予定", { through: "2026-12-20", busy: Array.from({ length: 501 }, () => ({ start: now, end: now })) }],
  ])("future が不正なとき(%s)は 400", async (_, future) => {
    expect((await planRequests([task]).today(now, { future })).status).toBe(400);
  });

  it("歩の重さは工程の重さで記録し、タスクの重さは使わない", async () => {
    const { today, writes } = planRequests([{ ...phased, due_at: "2026-12-07T18:00:00+09:00" }, noSteps]);
    await today(now);
    const write = writes.find((item) => item.path === "rpc/fm_record_day_decision");
    const placements = (write?.body as { p_placements: { task_id: string; load: string }[] }).p_placements;
    expect(placements).toHaveLength(2);
    expect(placements.map((item) => item.load)).toEqual(["light", "light"]);
  });
});
