import * as rhythm from "@felsmata/rhythm";
import { afterEach, expect, it, vi } from "vitest";
import { buildDayPlan } from "../../src/planning/day-plan";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeNode } from "../tasks/fake-task-tree";
import { answer, day, question, readPlan, server } from "./question-api";
import { instant, studentDay } from "./student-day";
import { consented, taskRow } from "../tasks/task-tree-api";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const input = { ...day, future: { through: "2026-12-10", busy: [] } };

function shortage() {
  const state = server();
  state.history.previous.set(state.task.id, { outlook: "tight" });
  state.task.due_at = instant("09:50");
  Object.assign(state.node, { minutes: 55, minutes_source: "table", splittable: true, ai_assist: "prep" });
  return state;
}

const checked = {
  ...input, capacity: { version: 1 },
  events: [{ start: instant("09:50"), end: "2026-12-08T04:00:00+09:00", title: "授業と外出" }],
  future: { ...input.future, busy: [
    { start: "2026-12-08T04:00:00+09:00", end: "2026-12-09T04:00:00+09:00", title: "外出" },
  ] },
};

const usual = {
  version: 1, sleep: { nights: 28, lastNight: 60, debt: 60, regularity: 60 },
  recovery: { days: 28, hrv: 60, restingHeartRate: 60 }, subjective: { level: "good", at: instant("08:00") },
} as const;

it("前回の見通しがないときと同じときは不足を聞かず、余白の減少と不足への変化で各1回だけ出す", async () => {
  const { task } = server();
  expect((await readPlan(input)).decision.question).toBeUndefined();
  task.due_at = instant("09:26");
  const tight = await readPlan(input);
  expect(tight.decision.outlooks[0]?.outlook).toBe("tight");
  expect(tight.decision.question?.topic).toBe("shortage");
  expect(tight.decision.question?.text).toContain("余白");
  expect(tight.decision.question?.text).not.toContain("0分足りない");
  expect((await readPlan(input)).decision.question).toBeUndefined();
  task.due_at = instant("09:15");
  const short = await question(input);
  expect(short.topic).toBe("shortage");
  expect((await readPlan(input)).decision.question).toBeUndefined();
  expect((await answer(short, "decline", input)).status).toBe(200);
  expect((await readPlan(input)).decision.question).toBeUndefined();
});

it("初回から不足しているだけでは期限の変更を尋ねない", async () => {
  const { task, history } = shortage();
  history.previous.clear();
  const { decision } = await readPlan(checked);
  expect(decision.outlooks[0]?.outlook).toBe("short");
  expect(decision.question?.topic).not.toBe("shortage");
  expect(history.previous.get(task.id)?.outlook).toBe("short");
  expect((await readPlan(checked)).decision.question).toBeUndefined();
});

it("延長の質問と通話用の休む試算で代替案を再探索しない", async () => {
  const urgent = taskRow({ due_at: instant("09:25") });
  fakeNode(urgent, "提出する", { minutes: 40, minutes_source: "stated" });
  const later = taskRow({ due_at: "2026-12-08T17:00:00+09:00" });
  fakeNode(later, "まとめる", { minutes: 30, minutes_source: "stated" });
  const search = vi.spyOn(rhythm, "projectSchedule");
  const retry = vi.spyOn(rhythm, "tryChange");
  const result = await buildDayPlan({
    ...studentDay("09:00", "usual"), capacity: usual, events: [], tasks: [urgent, later],
    future: { ...input.future, calendarChecked: true },
    questions: { answered: new Map(), pending: [], previous: new Map([[urgent.id, { outlook: "tight" }]]) },
  }, "call");
  expect(result.decision.question?.options.some(o => o.id.startsWith("ask-"))).toBe(true);
  expect(result.ifResting?.has(later.id)).toBe(true);
  expect(search).toHaveBeenCalledTimes(1);
  expect(retry).not.toHaveBeenCalled();
});

it("腕時計の有無で開始指定を外す質問の選択肢を変えない", async () => {
  const urgent = taskRow({ title: "提出", due_at: instant("10:00") });
  fakeNode(urgent, "提出する", { minutes: 45, minutes_source: "stated" });
  const other = taskRow({ title: "資料", load: "heavy", due_at: "2026-12-10T17:00:00+09:00", planned_at: instant("09:00") });
  fakeNode(other, "確認する", { minutes: 20, minutes_source: "stated", splittable: false });
  for (const title of ["前半", "後半"]) fakeNode(other, title, { minutes: 150, minutes_source: "stated" });
  const mid = taskRow({ title: "連絡", load: "light", due_at: "2026-12-09T17:00:00+09:00" });
  fakeNode(mid, "連絡する", { minutes: 60, minutes_source: "stated" });
  const scenario = {
    ...studentDay("09:00", "usual"), tasks: [urgent, other, mid], future: input.future,
    events: [{ start: instant("07:30"), end: instant("09:00"), title: "移動", noTaskOnly: true },
      { start: instant("10:00"), end: instant("14:00"), title: "授業", noTaskOnly: true },
      { start: instant("14:50"), end: "2026-12-08T04:00:00+09:00", title: "外出", noTaskOnly: true }],
    questions: { answered: new Map<string, string>(), pending: [], previous: new Map([[urgent.id, { outlook: "tight" as const }]]) },
  };
  const withWatch = await buildDayPlan({ ...scenario, capacity: usual });
  const noWatch = await buildDayPlan({ ...scenario, capacity: { version: 1 } });
  const options = withWatch.decision.question?.options;
  expect(options?.map(o => o.id)).toEqual(["move-" + other.id, expect.stringMatching(/^ask-/u), "decline"]);
  expect(noWatch.decision.question?.options).toEqual(options);
});

it("同じ余力なら腕時計がなくても、端末に届く不足・対策・延長の質問は同じ", async () => {
  const { history, task } = shortage();
  const withWatch = await readPlan({ ...checked, capacity: usual });
  history.previous.set(task.id, { outlook: "tight" });
  const noWatch = await readPlan(checked);
  expect(withWatch.capacity?.uncertain).toBe(false);
  expect(noWatch.capacity?.uncertain).toBe(true);
  expect(noWatch.decision.outlooks[0]?.remedies).toEqual(["ask"]);
  expect(noWatch.decision.question?.topic).toBe("shortage");
  for (const key of ["outlooks", "alternatives", "question"] as const) {
    expect(noWatch.decision[key]).toEqual(withWatch.decision[key]);
  }
});

it("新しい計画では翌日に空きがなければ、試算で不足が消えた最初の期限を相談してから保存する", async () => {
  const { task, effects } = shortage();
  const { decision } = await readPlan(checked);
  expect(decision.alternatives).toEqual([{ kind: "deadline", taskId: task.id, extendDays: 2, resolves: true, shortageAfter: 0 }]);
  expect(decision.outlooks[0]?.remedies).toEqual(["ask"]);
  const q = decision.question;
  const ask = q?.options.find(o => o.id.startsWith("ask-"));
  if (!q || !ask) throw new Error("試算した締切の選択肢がない");
  expect(ask.label).toContain("12月9日9時50分");
  expect(effects).toEqual([]);
  const result = await answer(q, ask.id, checked);
  const reply: unknown = await result.json();
  expect(reply).toMatchObject({ plan: { decision: { outlooks: [{ shortageMinutes: 0 }] } } });
  expect(JSON.stringify(reply)).not.toContain("callProjection");
  expect(task.due_at).toBe("2026-12-09T00:50:00.000Z");
  expect(effects).toHaveLength(1);
});

it("先の予定が未確認なら延長案を出さず、以前の選択肢でも変更しない", async () => {
  const { effects } = shortage();
  const q = await question(checked);
  const ask = q.options.find(o => o.id.startsWith("ask-"));
  if (!ask) throw new Error("相談する期限がない");
  const unconfirmed = { ...checked, future: { ...checked.future, calendarChecked: false } };
  const { decision } = await readPlan(unconfirmed);
  expect(decision.alternatives).toEqual([]);
  expect(decision.outlooks[0]?.remedies).toEqual([]);
  expect(decision.question).toBeUndefined();
  expect((await answer(q, ask.id, unconfirmed)).status).toBe(409);
  expect(effects).toEqual([]);
});

it("新しい計画の下準備は同意と接続があるときだけ提案し、到着するまで見積もりを変えない", async () => {
  const { task, node, profile, grants, history } = shortage();
  grants.push({ id: crypto.randomUUID() });
  expect((await readPlan(checked)).decision.alternatives.some(a => a.kind === "prep")).toBe(false);
  Object.assign(profile, consented);
  history.previous.set(task.id, { outlook: "tight" });
  const { decision } = await readPlan(checked);
  expect(decision.alternatives).toContainEqual({ taskId: task.id, kind: "prep", resolves: true, shortageAfter: 0 });
  expect(decision.outlooks[0]?.remedies).toEqual(["prep", "ask"]);
  const q = decision.question;
  if (!q) throw new Error("下準備の選択肢がない");
  const result = await answer(q, "prep-" + node.id, checked);
  expect(await result.json()).toMatchObject({ plan: { decision: { outlooks: [{ remainingMinutes: 55 }] } } });
  expect((await readPlan(checked)).decision.alternatives.some(a => a.kind === "prep")).toBe(false);
});

it("開始指定を過ぎた一歩は下準備が届いても分数が変わらないので短縮案に数えない", async () => {
  const { task, profile, grants } = shortage();
  task.planned_at = instant("08:00");
  Object.assign(profile, consented);
  grants.push({ id: crypto.randomUUID() });
  const { decision } = await readPlan(checked);
  expect(decision.alternatives.some(a => a.kind === "prep")).toBe(false);
  expect(decision.outlooks[0]?.remedies).toEqual(["ask"]);
});

it("省略案では DB の省略可の一歩だけを外し、旧端末用の種類を増やさない", async () => {
  const { task, node } = shortage();
  node.minutes = 30;
  const optional = fakeNode(task, "補足の図", { minutes: 25, minutes_source: "table", skippable: true, after_ids: [node.id] });
  const { decision } = await readPlan(checked);
  expect(decision.alternatives).toContainEqual({
    taskId: task.id, kind: "scope", dropIds: [optional.id], resolves: true, shortageAfter: 0,
  });
  expect(decision.outlooks[0]?.remedies).toEqual(["ask"]);
  expect(node.done_at).toBeNull();
  expect(optional.done_at).toBeNull();
});

it("接続と同意がそろえば下準備を依頼でき、届くまでは不足も分数も変えない", async () => {
  const { task, node, profile, grants, effects, history } = shortage();
  const allowed = async () => {
    const offered = (await question(input)).options.some(c => c.id.startsWith("prep-"));
    history.previous.set(task.id, { outlook: "tight" });
    return offered;
  };
  expect(await allowed()).toBe(false);
  profile.ai_consent_version = "ai-v2";
  profile.ai_consent_at = day.now;
  expect(await allowed()).toBe(false);
  grants.push({ id: crypto.randomUUID() });
  const before = await readPlan(input);
  const q = before.decision.question;
  const shortageMinutes = before.decision.outlooks[0]?.shortageMinutes;
  expect(shortageMinutes).toBeGreaterThan(0);
  expect(q).toMatchObject({ topic: "shortage", taskId: task.id, contact: true });
  const prep = q?.options.find(c => c.id === "prep-" + node.id);
  if (!q || !prep) throw new Error("下準備を選べない");
  expect(prep.label).toContain("下準備をAIに頼む");
  expect(prep.label).toContain("届いたら自分で確認");
  expect(prep.label).not.toMatch(/\d+分/u);
  expect(prep.outcome).toBe("計画はそのまま。");
  const res = await answer(q, prep.id, input);
  expect(await res.json()).toMatchObject({
    changed: prep.outcome, plan: {
      decision: { outlooks: [{ remainingMinutes: 55, shortageMinutes }], blocks: before.decision.blocks },
      spread: [{ remainingActions: 1, remainingMinutes: 55 }],
    },
  });
  expect((await answer(q, prep.id, input)).status).toBe(200);
  expect(effects).toEqual([{ task: { id: task.id, updated_at: task.updated_at, nodes: [{ id: node.id, prep_requested: true }] } }]);
  expect(node.done_at).toBeNull();
  expect(node.minutes).toBe(55);
  Object.assign(task, { fm_task_preparations: [{ node_id: node.id }] });
  const ready = await readPlan(input);
  expect(ready.decision.outlooks).toMatchObject([{ remainingMinutes: 14, shortageMinutes: 0 }]);
  expect(ready.spread).toMatchObject([{ remainingActions: 1, remainingMinutes: 14 }]);
  expect(ready.nextAction?.nodeId).toBe(node.id);
});

it("重い作業の時間だけが不足するときは、届いても不足を減らせない軽作業を候補にしない", async () => {
  const base = studentDay("09:00", "usual");
  const task = taskRow({ title: "原稿", load: "light", due_at: instant("11:50") });
  fakeNode(task, "資料を集める", { minutes: 20, minutes_source: "table", ai_assist: "prep" });
  const heavy = fakeNode(task, "下書き", { minutes: 80, minutes_source: "table", demand_cognitive: 3, ai_assist: "prep" });
  const { decision } = await buildDayPlan({
    ...base, profile: { ...base.profile, ...consented }, tasks: [task], events: [], doneMinutesToday: 90, doneHeavyMinutesToday: 90,
    questions: { preparationGrant: true, answered: new Map(), pending: [], previous: new Map([[task.id, { outlook: "tight" }]]) },
  });
  expect(new Set(decision.blocks.map(b => b.actionId)).size).toBe(2);
  expect(decision.question?.options.filter(o => o.id.startsWith("prep-")).map(o => o.id)).toEqual(["prep-" + heavy.id]);
});

it("本人の作業枠がない行動は依頼の候補にせず、期限の相談を残す", async () => {
  const { node, profile, grants } = shortage();
  Object.assign(profile, consented);
  grants.push({ id: crypto.randomUUID() });
  node.splittable = false;
  const q = await question(input);
  expect(q.options.map(o => o.id)).toEqual([expect.stringMatching(/^ask-/u), "decline"]);
});

it.each(["成果物の到着", "同意の取り消し", "接続の解除"])("質問の表示後に%sがあれば古い依頼を受け付けない", async change => {
  const { task, node, profile, grants, effects } = shortage();
  Object.assign(profile, consented);
  grants.push({ id: crypto.randomUUID() });
  const q = await question(input);
  const id = "prep-" + node.id;
  expect(q.options.map(o => o.id)).toContain(id);
  if (change === "成果物の到着") Object.assign(task, { fm_task_preparations: [{ node_id: node.id }] });
  else if (change === "同意の取り消し") profile.ai_consent_at = null;
  else grants.pop();
  expect((await answer(q, id, input)).status).toBe(409);
  expect(effects).toEqual([]);
});

it("先の締切のための開始指定だけを外して不足を減らし、着信の開始候補も更新する", async () => {
  const { task, node, tasks, effects } = shortage();
  node.minutes = 40;
  const other = taskRow({ title: "棚の整理", load: "light", planned_at: day.now });
  fakeNode(other, "棚を拭く", { minutes: 20, minutes_source: "table" });
  tasks.push(other);
  const before = await readPlan(input);
  const q = before.decision.question;
  const move = q?.options.find(c => c.id.startsWith("move-"));
  if (!q || !move) throw new Error("開始指定の変更を選べない");
  expect(move.label).toContain("棚の整理");
  expect(move.outcome).toContain("不足");
  const scheduler = fakeScheduler();
  const res = await answer(q, move.id, input, scheduler.bindings);
  const body: unknown = await res.json();
  expect(body).toMatchObject({ changed: move.outcome, plan: { decision: { outlooks: [{ taskId: task.id, shortageMinutes: 0 }] } } });
  expect(scheduler.agreed).toEqual([[]]);
  expect(other.planned_at).toBeNull();
  expect(effects).toHaveLength(1);
});

it("相談して日時が決まった選択だけを期限にして、予告した不足の変化と一致させる", async () => {
  const { task, effects } = shortage();
  const q = await question(input);
  const due = q.options.find(c => c.id.startsWith("ask-"));
  if (!due) throw new Error("相談後の日時を選べない");
  expect(due.label).toContain("12月8日9時50分");
  const result = await answer(q, due.id, input);
  const at = "2026-12-08T00:50:00.000Z";
  expect(await result.json()).toMatchObject({
    changed: due.outcome, plan: { decision: { outlooks: [{ dueAt: Date.parse(at), shortageMinutes: 0 }] } },
  });
  expect(due.outcome).toContain("不足");
  expect((await answer(q, due.id, input)).status).toBe(200);
  expect(effects).toHaveLength(1);
  expect(task.due_at).toBe(at);
});

it("断ったら不足が残っていても再度聞かず、期限を勝手に延ばさない", async () => {
  const { task } = shortage();
  const q = await question(input);
  const res = await answer(q, "decline", input);
  expect(await res.json()).toHaveProperty("changed", "計画はそのまま。");
  expect((await readPlan(input)).decision.question).toBeUndefined();
  expect(task.due_at).toBe(instant("09:50"));
});
