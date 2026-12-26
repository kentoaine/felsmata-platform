import { afterEach, expect, it, vi } from "vitest";
import { fakeNode } from "../tasks/fake-task-tree";
import { request } from "../groups/group-request";
import { answer, day, question, readPlan, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

function withDeadline() {
  const state = server();
  state.task.due_at = null;
  const prompt = { id: crypto.randomUUID(), position: 0, question: "締切はいつまで？", options: ["今日の午前9時10分", "明日17時"] };
  state.task.fm_task_questions.push(prompt);
  return { ...state, prompt };
}

it("未回答の締切を答えると、予告した見通しと日時が一度だけ反映される", async () => {
  const { task, prompt, effects, db } = withDeadline();
  const q = await question();
  expect(q).toMatchObject({ id: "task-" + prompt.id, topic: "task", taskId: task.id, contact: true });
  expect(db.mock.calls.find(([url]) => url.pathname.endsWith("/fm_tasks"))?.[0].searchParams.get("select"))
    .toContain("fm_task_questions(");
  const option = q.options.find(item => item.label.includes("9時10分"));
  if (!option) throw new Error("選択肢がない");
  const res = await answer(q, option.id);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    changed: option.outcome,
    plan: { decision: { outlooks: [{ taskId: task.id, dueAt: Date.parse(instant("09:10")), outlook: "short" }] } },
  });
  expect(option.outcome).toContain("時間が足りない");
  expect((await answer(q, option.id)).status).toBe(200);
  expect(effects).toHaveLength(1);
  expect(task.due_at).toBe(new Date(instant("09:10")).toISOString());
  expect(task.fm_task_questions).toEqual([]);
});

it("日時が決まらない問いを計画に出さず、本人が指定した締切だけを旧版の回答でも保存する", async () => {
  const { task, prompt } = withDeadline();
  prompt.options = ["明日か明後日", "来週"];
  expect((await readPlan()).decision.question).toBeUndefined();
  const res = await request("POST", "/v1/tasks/" + task.id + "/questions/" + prompt.id + "/answer", { text: "2030年1月7日の午後5時半に決まった" });
  expect(res.status).toBe(200);
  expect(task.due_at).toBe("2030-01-07T08:30:00.000Z");
});

it.each(["明日か明後日の17時", "明日", "明日12時から17時", "来週の午後", "17時ごろ", "明日の17時かも", "2030年2月30日の午前10時", "明日17時ではなく未定"])(
  "%s は締切の候補にしない", async label => {
    const { prompt, effects } = withDeadline();
    prompt.options = [label, "未定"];
    expect((await readPlan(day)).decision.question).toBeUndefined();
    expect(effects).toEqual([]);
  });

it("本人が日時を保留したときは分解や締切の変更をしない", async () => {
  const { task, prompt, effects } = withDeadline();
  task.due_at = instant("20:00");
  const res = await request("POST", "/v1/tasks/" + task.id + "/questions/" + prompt.id + "/answer", { text: "明日17時かも" });
  expect(res.status).toBe(200);
  expect(task.due_at).toBe(instant("20:00"));
  expect(effects).toEqual([{ task: { id: task.id, updated_at: task.updated_at }, question: { id: prompt.id, answer: "明日17時かも" } }]);
});

it("枚数を変えると当日の空きに入るときだけ、工程表で見積もり直した結果を返す", async () => {
  const { task, node, effects } = server();
  task.kind = "slides";
  task.due_at = null;
  task.quantity = 20;
  const parent = fakeNode(task, "本文", { is_action: false, phase_key: "build" });
  Object.assign(node, { parent_id: parent.id, minutes: 95, minutes_source: "table", demand_cognitive: 1, demand_physical: 1 });
  const fixed = fakeNode(task, "提出", { minutes: 10, minutes_source: "stated" });
  task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "何枚くらい？", options: ["4枚まで", "20枚以上"] });
  const input = { ...day, events: [{ title: "", start: instant("09:45"), end: instant("23:59") }] };
  const q = await question(input);
  expect(q).toMatchObject({ topic: "task", taskId: task.id });
  expect(q.text).toContain("何枚");
  const choice = q.options.find(c => c.label.includes("4枚"));
  if (!choice) throw new Error("量を選べない");
  expect(choice.outcome).toBe("次は「下書き」になる。");
  const res = await answer(q, choice.id, input);
  expect(await res.json()).toMatchObject({ changed: choice.outcome, plan: { nextAction: { title: "下書き", start: Date.parse(day.now) } } });
  expect(node.minutes).toBe(25);
  expect(task.quantity).toBe(4);
  expect(fixed.minutes).toBe(10);
  expect((await answer(q, choice.id, input)).status).toBe(200);
  expect(effects).toHaveLength(1);
  expect((await readPlan(input)).decision.question).toBeUndefined();
});

it("下書きだけの投稿数を変更しても、確認依頼や公開作業を見積もりに戻さない", async () => {
  const { task, node } = server();
  task.title = "SNS投稿は下書きだけ";
  task.kind = "social_post";
  task.due_at = null;
  task.quantity = 10;
  Object.assign(node, { minutes: 100, minutes_source: "table", demand_cognitive: 1, demand_physical: 1 });
  task.fm_task_questions.push({ id: crypto.randomUUID(), position: 0, question: "何件？", options: ["1件", "10件"] });
  const input = { ...day, events: [{ title: "", start: instant("09:45"), end: instant("23:59") }] };
  const q = await question(input);
  const choice = q.options.find(c => c.label.includes("1件"));
  if (!choice) throw new Error("量を選べない");
  expect((await answer(q, choice.id, input)).status).toBe(200);
  expect(task.quantity).toBe(1);
  expect(node.minutes).toBe(10);
});

it("どこから始めるかは、残った工程の順だけを変え、同じ答えで再度並べ直さない", async () => {
  const { task, node, effects } = server();
  node.title = "構成を決める";
  const done = fakeNode(task, "確認済み", { done_at: instant("08:00") });
  const next = fakeNode(task, "資料を集める", { minutes: 10, minutes_source: "observed" });
  const id = crypto.randomUUID();
  task.fm_task_questions.push({ id, position: 0, question: "どこから始める？", options: ["構成から", "資料集めから"] });
  const q = await question();
  expect(q).toMatchObject({ topic: "task", id: "task-" + id, taskId: task.id });
  const choice = q.options.find(c => c.label.includes("資料"));
  if (!choice) throw new Error("工程を選べない");
  expect(choice.outcome).toBe("次は「資料を集める」になる。");
  const res = await answer(q, choice.id);
  expect(await res.json()).toMatchObject({ changed: choice.outcome, plan: { nextAction: { nodeId: next.id } } });
  expect(next.position).toBe(0);
  expect(node.position).toBe(2);
  expect(done.position).toBe(1);
  expect((await answer(q, choice.id)).status).toBe(200);
  expect(effects).toHaveLength(1);
});

it("量が変わっても本人の見積もりしかない仕事や、どの工程か一意に決められない問いは出さない", async () => {
  const { task, node } = server();
  task.kind = "slides";
  node.title = "構成を読む";
  fakeNode(task, "構成を書く", { minutes: 15, minutes_source: "observed" });
  task.fm_task_questions.push(
    { id: crypto.randomUUID(), position: 0, question: "何枚？", options: ["2枚", "50枚"] },
    { id: crypto.randomUUID(), position: 1, question: "どこから始める？", options: ["構成から", "ほか"] },
  );
  expect((await readPlan()).decision.question).toBeUndefined();
});
