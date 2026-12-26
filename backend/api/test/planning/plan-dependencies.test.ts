import { tryChange, verifyDecision } from "@felsmata/rhythm";
import { afterEach, expect, it, vi } from "vitest";
import { actionWorks } from "../../src/tasks/action-works";
import { buildDayPlan, type DayPlan, type DayPlanInput } from "../../src/planning/day-plan";
import { prepareDay, projectDays } from "../../src/planning/day-projection";
import { Db } from "../../src/db";
import { planningTask } from "../../src/models";
import { todaysPlan } from "../../src/planning/today";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeNode } from "../tasks/fake-task-tree";
import { env, fakeDb, request, userId } from "../groups/group-request";
import { oldDayPlan } from "../old-build-models";
import { server } from "./question-api";
import { instant, studentDay } from "./student-day";
import { taskRow } from "../tasks/task-tree-api";

afterEach(() => vi.unstubAllGlobals());

const capacity = { version: 1 } as const;
const now = instant("09:00");
const profile = { ...studentDay("09:00", "usual").profile, user_id: userId };
const base = { now, events: [], capacity, future: { through: "2026-12-10", busy: [], calendarChecked: true } };

it("11時の開始合意は木の先頭が待つ前提行動に付く", async () => {
  const task = taskRow({ due_at: instant("17:00"), planned_at: instant("11:00") });
  const size = { minutes: 20, minutes_source: "stated" as const };
  const next = fakeNode(task, "本文を仕上げる", size);
  const first = fakeNode(task, "図表を確認する", { ...size, after_ids: [] });
  next.after_ids = [first.id];
  const plan = await buildDayPlan({ ...base, profile, timeZone: "Asia/Tokyo", sleep: [], tasks: [planningTask.parse(task)] });
  expect(plan.decision.blocks).toMatchObject([
    { actionId: first.id, start: Date.parse(instant("11:00")), agreed: true },
    { actionId: next.id, agreed: false },
  ]);
  expect(plan.decision.conflicts).toEqual([]);
  expect(plan.decision.held).toEqual([]);
});

it("循環で開始できる行動がなければ依存先を飛び越えて開始合意を付けない", () => {
  const task = taskRow({ due_at: instant("17:00"), planned_at: instant("11:00") });
  const first = fakeNode(task, "本文を仕上げる");
  const last = fakeNode(task, "図表を確認する", { after_ids: [first.id] });
  first.after_ids = [last.id];
  const plan = prepareDay({ ...base, profile, timeZone: "Asia/Tokyo", sleep: [], tasks: [planningTask.parse(task)] });
  expect(plan.engine.agreed).toEqual([]);
});

it("半分進んだ気の重い行動は、残り35分を初回の15分で区切らない", async () => {
  const task = taskRow({ due_at: instant("17:00") });
  const step = fakeNode(task, "本文", {
    minutes: 70, minutes_source: "stated", progress_percent: 50, demand_emotional: 3, splittable: true,
  });
  const plan = await buildDayPlan({ ...base, profile, timeZone: "Asia/Tokyo", sleep: [], tasks: [planningTask.parse(task)] });
  expect(plan.decision.blocks.map(b => [b.actionId, (b.end - b.start) / 60_000])).toEqual([[step.id, 35]]);
});

it("通話で今日を休む試算と、日付だけの締切を持つ行動の辞退を実際に反映した計画が一致する", () => {
  const task = taskRow({ due_at: "2026-12-08T23:59:00+09:00" });
  const node = fakeNode(task, "図を確認する", { minutes: 25, minutes_source: "stated" });
  const input = { ...base, timeZone: "Asia/Tokyo", profile, tasks: [planningTask.parse(task)], sleep: [] };
  const day = prepareDay(input);
  const trial = tryChange(day.engine, { kind: "decline", taskId: task.id });
  const resting = { ...input, declined: [{ actionId: node.id, until: "2026-12-08T04:00:00+09:00" }] };
  const actual = prepareDay(resting);
  const result = projectDays(resting, actual);
  expect(trial.input.tasks).toEqual(actual.engine.tasks);
  expect(trial.decision.blocks).toEqual([]);
  expect(trial.futureDecisions[0]?.blocks).toEqual(result.tomorrow?.blocks);
  expect(trial.resolves).toBe(true);
  expect(trial.input.days).toEqual(day.engine.days);
  expect(verifyDecision(trial.input, trial)).toEqual([]);
});

it("通話だけが内部の計画入力と全期間の配置を再利用し、端末の計画と通話の応答には含めない", async () => {
  const { task, node } = server();
  task.due_at = "2026-12-08T17:00:00+09:00";
  Object.assign(node, { minutes: 120, splittable: true, needs: ["校正用の資料"] });
  const db = new Db(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY);
  const day = { ...base, sleep: [] };
  const regular = await todaysPlan(db, env, userId, day);
  expect(regular).not.toHaveProperty("callProjection");
  const { callProjection, plan } = await todaysPlan(db, env, userId, day, "call");
  if (!callProjection) throw new Error("通話用の計画がない");
  expect(callProjection.decision.blocks).toBe(plan.decision.blocks);
  expect(callProjection.futureDecisions[0]?.blocks.length).toBeGreaterThan(0);
  expect(verifyDecision(callProjection.engine, callProjection)).toEqual([]);
  expect(tryChange(callProjection.engine, { taskId: task.id, kind: "decline" }).decision.blocks).toEqual([]);
  expect(plan).toEqual(regular.plan);
  const response = await request("POST", "/v1/calls", { ...day, kind: "manual" }, { bindings: fakeScheduler().bindings });
  expect(response.status).toBe(201);
  const daily = await request("POST", "/v1/plan/today", day);
  expect(daily.status).toBe(200);
  expect(JSON.stringify([plan, await daily.json(), await response.json()])).not.toMatch(/callProjection|futureDecisions|校正用の資料/u);
});

function report() {
  const task = taskRow({ due_at: "2026-12-09T17:00:00+09:00" });
  const read = fakeNode(task, "調査", { is_action: false });
  const write = fakeNode(task, "執筆", { is_action: false });
  const size = { minutes: 25, minutes_source: "table" as const };
  const done = fakeNode(task, "設問を読む", { ...size, parent_id: read.id, done_at: now });
  const waiting = fakeNode(task, "資料を集める", { ...size, parent_id: read.id, after_ids: null });
  const free = fakeNode(task, "図の枠を作る", { ...size, parent_id: write.id, after_ids: [], skippable: true, needs: ["見本の図"] });
  const final = fakeNode(task, "本文を書く", { ...size, parent_id: write.id, after_ids: [done.id, waiting.id, free.id] });
  const declined = [{ actionId: waiting.id, until: "2026-12-08T04:00:00+09:00" }];
  return { task, read, write, waiting, free, final, declined };
}

it("計画の取得で木順・空配列・依存指定を区別し、完了した先行分を除く", () => {
  const { task, read, write, waiting, free, final } = report();
  const works = actionWorks(planningTask.parse(task), new Map());
  expect(works[0]).not.toHaveProperty("after");
  expect(works).toMatchObject([
    { id: waiting.id, goalId: read.id, skippable: false },
    { id: free.id, goalId: write.id, after: [], skippable: true, needs: ["見本の図"] },
    { id: final.id, goalId: write.id, after: [waiting.id, free.id], skippable: false },
  ]);
});

it("チームへの相談は本人の紐づけを読めたときだけ出し、端末の申告や別のタスクから推測しない", async () => {
  const task = taskRow({ due_at: instant("09:20") });
  fakeNode(task, "発表資料を整える", { minutes: 60, minutes_source: "table" });
  let links: unknown = [{ fm_task_id: crypto.randomUUID() }];
  const db = fakeDb().mockImplementation(url => {
    if (url.pathname.endsWith("/fm_profiles")) return Response.json([profile]);
    if (url.pathname.endsWith("/fm_tasks")) return Response.json([task]);
    if (url.pathname.endsWith("/fm_group_task_links")) return Response.json(links);
    if (url.pathname.endsWith("/fm_record_day_decision")) return new Response(null, { status: 204 });
    return Response.json([]);
  });
  const offer = async () => {
    const response = await request("POST", "/v1/plan/today", { ...base, teamTaskIds: [task.id] });
    expect(response.status).toBe(200);
    const plan = await response.json<DayPlan>();
    expect(oldDayPlan.safeParse(plan).success).toBe(true);
    expect(plan.decision.outlooks[0]?.remedies).toEqual(["ask"]);
    return plan.decision.alternatives.filter(a => a.kind === "team");
  };
  expect(await offer()).toEqual([]);
  links = [{ fm_task_id: task.id }];
  expect(await offer()).toEqual([{ kind: "team", taskId: task.id, resolves: true, shortageAfter: 0 }]);
  links = null;
  expect(await offer()).toEqual([]);
  const calls = db.mock.calls.filter(([url]) => url.pathname.endsWith("/fm_group_task_links"));
  expect(calls).toHaveLength(3);
  for (const [url, init] of calls) {
    expect(init.method).toBe("GET");
    expect(url.searchParams.get("select")).toBe("fm_task_id");
    expect(url.searchParams.get("user_id")).toBe("eq." + userId);
  }
});

it("名前で登録した図書館への移動は今日の空きと好みが一致したときだけ試し、案には区分と分数だけを付ける", async () => {
  const task = taskRow({ due_at: "2026-12-08T20:00:00+09:00", load: "normal" });
  fakeNode(task, "草稿を整える", { minutes: 80, minutes_source: "stated", demand_cognitive: 2, splittable: true });
  const tomorrow = Date.parse("2026-12-08T00:00:00+09:00");
  const time = (minutes: number) => new Date(tomorrow + minutes * 60_000).toISOString();
  const busy = (start: number, end: number) => ({ start: time(start), end: time(end), noTaskOnly: true, title: "予定" });
  const input: DayPlanInput = {
    ...base, timeZone: "Asia/Tokyo", profile, dayStart: instant("07:30"), sleep: [], tasks: [planningTask.parse(task)],
    places: [
      { start: instant("08:00"), end: instant("16:00"), kind: "home" },
      { start: instant("17:00"), end: instant("18:00"), kind: "other", name: "市立図書館" },
    ],
    future: { through: "2026-12-08", busy: [
      busy(240, 540), busy(550, 600), ...Array.from({ length: 15 }, (_, i) => busy(605 + i * 10, 610 + i * 10)), busy(755, 1440),
    ] },
  };
  const without = await buildDayPlan(input);
  expect(without.decision.alternatives.some(a => a.kind === "place")).toBe(false);
  input.placePreferences = [{ created_at: now, context: { place: "other", name: "市立図書館", load: "any", stance: "suits" } }];
  const { decision } = await buildDayPlan(input);
  expect(decision.alternatives).toContainEqual({
    kind: "place", taskId: task.id, minutesToday: 10, toPlace: "other", resolves: true, shortageAfter: 0,
  });
  expect(JSON.stringify(decision.alternatives)).not.toContain("市立図書館");
  input.events = [{ start: instant("17:00"), end: instant("18:00"), title: "講義" }];
  const full = await buildDayPlan(input);
  expect(full.decision.alternatives.some(a => a.kind === "place")).toBe(false);
});

it("計画APIは依存元の辞退中に独立した行動を出し、工程の期限を返す。要件の本文や試算は保存しない", async () => {
  const { task, read, write, waiting, free, final, declined } = report();
  const db = fakeDb().mockImplementation(url => {
    if (url.pathname.endsWith("/fm_profiles")) return Response.json([profile]);
    if (url.pathname.endsWith("/fm_tasks")) return Response.json([task]);
    if (url.pathname.endsWith("/fm_record_day_decision")) return new Response(null, { status: 204 });
    return Response.json([]);
  });
  const response = await request("POST", "/v1/plan/today", { ...base, declined });
  expect(response.status).toBe(200);
  const plan = await response.json<DayPlan>();
  const select = db.mock.calls.find(([url]) => url.pathname.endsWith("/fm_tasks"))?.[0].searchParams.get("select");
  expect(select).toContain("after_ids,skippable,needs");
  expect(select).not.toContain("brief");
  expect(oldDayPlan.safeParse(plan).success).toBe(true);
  expect(plan.decision.blocks.map(b => b.actionId)).toEqual([free.id]);
  expect(plan.decision.milestones).toMatchObject([
    { taskId: task.id, goalId: read.id, plannedDay: "2026-12-08" },
    { taskId: task.id, goalId: write.id, plannedDay: "2026-12-09" },
  ]);
  expect(plan.spread?.[0]?.days.flatMap(d => d.steps?.map(s => s.actionId))).toEqual([free.id, waiting.id, final.id]);
  expect(JSON.stringify(plan)).not.toContain("見本の図");
  const writes = db.mock.calls.filter(([, init]) => init.method === "POST").map(([, init]) => init.body);
  expect(JSON.stringify(writes)).not.toMatch(/見本の図|milestones|alternatives|capacity|after_ids|skippable/u);
  const input = { ...base, profile, timeZone: "Asia/Tokyo", tasks: [planningTask.parse(task)], sleep: [], declined };
  const prepared = prepareDay(input);
  const projection = projectDays(input, prepared);
  expect(verifyDecision(prepared.engine, projection)).toEqual([]);
  expect(plan.decision.milestones).toEqual(projection.decision.milestones);
});
