import { afterEach, expect, it, vi } from "vitest";
import type { DayPlan } from "../../src/planning/day-plan";
import { fakeNode } from "../tasks/fake-task-tree";
import { taskRow } from "../tasks/task-tree-api";
import { answer, day, question, readPlan, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

function slot(id: string, date: string, time = "07:30", outcome = "pending") {
  const at = date + "T" + time + ":00+09:00";
  return { step_id: id, plan_date: date, placed_at: at, first_placed_at: at, planned_minutes: 20, outcome,
    part_index: 1, agreed: false };
}

function repeat() {
  const state = server();
  const { history, node } = state;
  for (const date of ["2026-12-04", "2026-12-05", "2026-12-06"]) history.placements.push(slot(node.id, date));
  return state;
}

function sample(action_id: string, task_id: string, active_seconds: number | null) {
  return { action_id, task_id, at: instant("08:00"), kind: "started", active_seconds, reason: null, load: "light", place_kind: "work" };
}

it("タイマーの満了は集中分だけを今日の余力に数え、完了にも残りの短縮にもしない", async () => {
  const { task, node, history } = repeat();
  history.samples.push(sample(node.id, task.id, 15 * 60));
  const { decision } = await readPlan();
  expect(decision.progress).toEqual([{ taskId: task.id, actionId: node.id, state: "in_progress" }]);
  expect(decision.startBy[0]?.state).toBe("started");
  expect(decision.outlooks[0]?.remainingMinutes).toBe(20);
  expect(decision.usedMinutes).toBe(15 + 20);
  expect(decision.question).toBeUndefined();
  expect(node.done_at).toBeNull();
});

it("履歴の読み取りに失敗した場合も、開始していないと決めずに点検を控える", async () => {
  const { history } = repeat();
  history.samples.push({ at: "invalid" });
  const { decision } = await readPlan();
  expect(decision.progress?.[0]?.state).toBe("unknown");
  expect(decision.question).toBeUndefined();
  expect(history.asked).toEqual([]);
});

it("予定を過ぎただけの行動は不明。完了、申告、開始、保留を区別し、取り下げを無視する", async () => {
  const { task, node, history } = server();
  node.splittable = true;
  const done = fakeNode(task, "章立て", { done_at: instant("08:30") });
  const partial = fakeNode(task, "図", { progress_percent: 50 });
  const started = fakeNode(task, "表");
  const next = fakeNode(task, "読み直す", { after_ids: [] });
  const waiting = fakeNode(task, "印刷", { after_ids: [next.id] });
  history.samples.push(sample(started.id, task.id, null));
  history.placements.push(slot(node.id, "2026-12-07"), slot(next.id, "2026-12-07", "08:00", "dropped"));
  const { decision } = await readPlan({
    ...day, events: [{ start: instant("09:00"), end: instant("23:59") }],
  });
  const states = new Map(decision.progress?.map(a => [a.actionId, a.state]));
  expect(states.get(node.id)).toBe("unknown");
  expect(states.get(done.id)).toBe("done");
  expect(states.get(partial.id)).toBe("in_progress");
  expect(states.get(started.id)).toBe("in_progress");
  expect(states.get(waiting.id)).toBe("blocked");
  task.due_at = null;
  const quiet = (await readPlan()).decision;
  expect(quiet.progress).toContainEqual({ taskId: task.id, actionId: next.id, state: "not_started" });
  expect(quiet.question).toBeUndefined();
  expect(JSON.stringify(quiet)).not.toContain("遅れ");
});

it("完了で見通しが変わらないときは不足分が減るだけでも聞かない", async () => {
  const { task } = server();
  task.due_at = instant("09:10");
  fakeNode(task, "見直し", { minutes: 20, minutes_source: "stated" });
  const { decision } = await readPlan();
  expect(decision.outlooks[0]?.outlook).toBe("short");
  expect(decision.question).toBeUndefined();
});

it("一歩の完了で不足が解消するときだけ聞き、選んだ一歩だけを消して組み直す", async () => {
  const { task, node, history } = server();
  task.due_at = instant("09:40");
  const next = fakeNode(task, "見直し", { minutes: 20, minutes_source: "stated", after_ids: [node.id] });
  const first = await readPlan();
  expect(first.decision.outlooks[0]?.outlook).toBe("short");
  const q = first.decision.question;
  if (!q) throw new Error("進み具合の確認がない");
  expect(q.topic).toBe("progress");
  expect(q.contact).toBe(false);
  expect(q.options.map(c => c.label)).toEqual(["できた", "まだ", "分け直す"]);
  expect(history.asked).toMatchObject([{ criterion: "a" }]);
  const chosen = history.asked[0]?.action_id === node.id ? node : next;
  const other = chosen === node ? next : node;
  const result = await answer(q, "done");
  expect(result.status).toBe(200);
  const { plan }: { plan: DayPlan } = await result.json();
  expect(plan.decision.outlooks[0]).toMatchObject({ remainingMinutes: 20, shortageMinutes: 0 });
  expect(plan.decision.question).toBeUndefined();
  expect(plan.decision.progress).toContainEqual({ taskId: task.id, actionId: chosen.id, state: "done" });
  expect(plan.nextAction?.nodeId).toBe(other.id);
  expect(chosen.done_at).not.toBeNull();
  expect(other.done_at).toBeNull();
  expect((await answer(q, "done")).status).toBe(200);
  expect((await answer(q, "not_yet")).status).toBe(409);
  expect((await answer({ ...q, id: q.id + "0" }, "done")).status).toBe(409);
});

it("余白が少ない課題も、完了すれば収まるなら候補になる", async () => {
  const { task, history } = server();
  task.due_at = instant("09:26");
  const plan = await readPlan();
  expect(plan.decision.outlooks[0]?.outlook).toBe("tight");
  expect(plan.decision.question).toMatchObject({ topic: "progress", contact: false });
  expect(history.asked[0]?.criterion).toBe("a");
});

it("同じ日の分割、未来、取り下げは3日に数えない。別々の3日目で見通しが変わらなくても1件", async () => {
  const { history, node, task } = server();
  task.due_at = null;
  history.placements.push(slot(node.id, "2026-12-04"), slot(node.id, "2026-12-04", "10:00"),
    slot(node.id, "2026-12-05", "07:30", "missed"), slot(node.id, "2026-12-06", "07:30", "dropped"),
    slot(node.id, "2026-12-09"));
  expect((await readPlan()).decision.question).toBeUndefined();
  history.placements.push(slot(node.id, "2026-12-07", "10:00"));
  const q = await question();
  expect(q).toMatchObject({ topic: "progress", contact: false, taskId: task.id });
  expect(history.asked).toMatchObject([{ criterion: "b", asked_state: "unknown", answer: null }]);
  expect((await readPlan()).decision.question).toBeUndefined();
  expect((await readPlan({ ...day, now: "2026-12-08T09:00:00+09:00" })).decision.question).toBeUndefined();
  expect(node.done_at).toBeNull();
});

it("「まだ」なら日が変わっても同じ状態を聞かず、実際に始めて見通しが変わるときは聞ける", async () => {
  const { history, node, task } = repeat();
  task.due_at = instant("09:20");
  const q = await question();
  const response = await answer(q, "not_yet");
  expect(await response.json()).toMatchObject({ plan: { decision: { outlooks: [{ remainingMinutes: 20 }] } } });
  const tomorrow = { ...day, now: "2026-12-08T09:00:00+09:00" };
  task.due_at = "2026-12-08T09:20:00+09:00";
  expect((await readPlan(tomorrow)).decision.question).toBeUndefined();
  history.samples.push(sample(node.id, task.id, null));
  expect((await question(tomorrow)).topic).toBe("progress");
  expect(history.asked.map(q => q.asked_state)).toEqual(["unknown", "in_progress"]);
  expect(node.done_at).toBeNull();
});

it("分け直すを選んでも木を変えず、該当する一歩だけを候補にする", async () => {
  const { task, node } = repeat();
  const q = await question();
  const result = await answer(q, "breakdown");
  expect(await result.json()).toMatchObject({ plan: { decision: {
    breakdownSuggestions: [{ taskId: task.id, actionId: node.id }], outlooks: [{ remainingMinutes: 20 }],
  } } });
  expect(task.fm_task_nodes).toHaveLength(1);
  expect(node.done_at).toBeNull();
  expect((await readPlan()).decision.breakdownSuggestions).toEqual([{ taskId: task.id, actionId: node.id }]);
});

it("複数の課題を別端末で同時に点検しても1問。保存できなければ聞かない", async () => {
  const { tasks, history } = repeat();
  const other = taskRow({ title: "別の課題" });
  const action = fakeNode(other, "提出する");
  tasks.push(other);
  for (const date of ["2026-12-04", "2026-12-05", "2026-12-06"]) history.placements.push(slot(action.id, date));
  const results = await Promise.all([readPlan(), readPlan()]);
  expect(results.filter(p => p.decision.question?.topic === "progress")).toHaveLength(1);
  expect((await readPlan()).decision.question).toBeUndefined();
  expect(history.asked).toHaveLength(1);
  history.save = () => new Response(null, { status: 503 });
  expect((await readPlan({ ...day, now: "2026-12-08T09:00:00+09:00" })).decision.question).toBeUndefined();
});
