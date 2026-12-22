import { afterEach, expect, it, vi } from "vitest";
import { request } from "./group-request";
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
