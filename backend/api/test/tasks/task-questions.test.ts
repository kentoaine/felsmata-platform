import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { TaskWithTree } from "../../src/models";
import { checkedQuestions } from "../../src/tasks/task-questions";
import { fakeNode, project } from "./fake-task-tree";
import { action, now, setup, slides, taskRow, type StoredQuestion } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const count = { text: "スライドは何枚くらい？", options: ["5枚まで", "10枚前後", "20枚以上"] };
const start = { text: "どこから始める？", options: ["構成から", "資料集めから"] };
const asking = { ...slides, questions: [count, start] };
const sent = z.looseObject({ answers: z.object({ question: z.string(), answer: z.string() }).array().optional() });
const question = (task: TaskWithTree, fields: Partial<StoredQuestion> = {}): StoredQuestion => ({
  id: crypto.randomUUID(), task_id: task.id, position: 0, question: count.text, options: count.options,
  answer: null, closed_at: null, ...fields,
});

function openTask() {
  const task = taskRow({ title: "ゼミ発表のスライド", kind: "slides" });
  const own = fakeNode(task, "紙に流れを書く", { origin: "user" });
  fakeNode(task, "見出しを並べる");
  project(task);
  return { task, own };
}

describe("分解のときに作る選択式の質問", () => {
  it("答えで木が変わる点を2つまで保存し、分解は先に完成させて、未回答の質問をタスクと一緒に返す", async () => {
    const state = setup({ answer: asking });
    const response = await state.post("/tasks", { title: "ゼミ発表のスライド", kind: "slides" });
    const body = await response.json<TaskWithTree>();
    expect(body.decompose_failed).toBe(false);
    expect(body.fm_task_nodes.map(n => n.title)).toEqual(["構成", "見出しを並べる", "資料を送る"]);
    expect(body.fm_task_questions).toEqual([
      { id: expect.any(String) as string, question: count.text, options: count.options, position: 0 },
      { id: expect.any(String) as string, question: start.text, options: start.options, position: 1 },
    ]);
    const { system, input } = state.modelInput();
    expect(system).toContain("答えによって木が大きく変わる点があるときだけ、最大2つ");
    expect(system).toContain("ゴールや終わりの基準、締切、かかる時間、体調は聞きません");
    expect(system).toContain("nodes はいちばんありそうな答えを仮定して最後まで作ります");
    expect(input).not.toHaveProperty("answers");
    const listed = await (await state.send("/tasks", "GET")).json<{ tasks: TaskWithTree[] }>();
    expect(listed.tasks[0]?.fm_task_questions).toHaveLength(2);
    expect(state.queries.find(q => q.startsWith("fm_tasks?") && q.includes("fm_task_questions(")))
      .toContain("fm_task_questions.closed_at=is.null");
  });

  it("質問が無ければ保存せず、空の配列を返す", async () => {
    const state = setup({ answer: slides });
    const body = await (await state.post("/tasks", { title: "授業発表のスライド" })).json<TaskWithTree>();
    expect(body.fm_task_questions).toEqual([]);
    expect(state.requested).not.toContain("POST fm_task_questions");
  });

  it.each([
    ["ゴールを聞く", { text: "何ができたら終わり？", options: ["提出", "発表"] }],
    ["締切を聞く", { text: "いつまでにやる？", options: ["今週", "来週"] }],
    ["かかる時間を聞く", { text: "何分くらいかかりそう？", options: ["短め", "長め"] }],
    ["時間の選択肢", { text: "練習はどのくらい？", options: ["30分", "1時間"] }],
    ["選択肢が1つ", { text: "形式は？", options: ["口頭"] }],
    ["選択肢が5つ", { text: "形式は？", options: ["a", "b", "c", "d", "e"] }],
    ["同じ選択肢", { text: "形式は？", options: ["口頭", " 口頭 "] }],
    ["その他を含む", { text: "形式は？", options: ["口頭", "その他"] }],
    ["長い問い", { text: "あ".repeat(41), options: ["はい", "いいえ"] }],
    ["長い選択肢", { text: "形式は？", options: ["あ".repeat(21), "口頭"] }],
    ["体調に触れる", { text: "形式は？", options: ["寝不足なので短く", "口頭"] }],
    ["空の問い", { text: " ", options: ["はい", "いいえ"] }],
  ])("%s質問は捨て、木は保存する", async (_, bad) => {
    const state = setup({ answer: { ...slides, questions: [bad, start] } });
    const body = await (await state.post("/tasks", { title: "授業発表のスライド" })).json<TaskWithTree>();
    expect(body.decompose_failed).toBe(false);
    expect(body.fm_task_questions.map(q => q.question)).toEqual([start.text]);
  });

  it("3つ以上や同じ問いの重複は先頭の2つに絞り、選択肢の両端の空白を除く", () => {
    const third = { text: "発表は誰に向ける？", options: [" 研究室 ", "学外"] };
    expect(checkedQuestions([third, { ...third, text: " 発表は誰に向ける？" }, count, start])).toEqual([
      { question: third.text, options: ["研究室", "学外"] }, { question: count.text, options: count.options },
    ]);
  });

  it("すでに質問を作ったタスクでは、未回答でも閉じていても作り直さない", async () => {
    const { task } = openTask();
    const state = setup({ rows: [task], answer: asking, questions: [question(task, { closed_at: now })] });
    const body = await (await state.post(`/tasks/${task.id}/decompose`, { force: true })).json<TaskWithTree>();
    expect(body.fm_task_questions).toEqual([]);
    expect(state.questions).toHaveLength(1);
    const { system, input } = state.modelInput();
    expect(system).toContain("questions は空の配列にします。");
    expect(system).not.toContain("最大2つ");
    expect(input).not.toHaveProperty("answers");
  });

  it("質問を読めないときは聞かずに分解し、保存に失敗しても木は残す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unread = setup({ answer: asking, context: { fail: "fm_task_questions" } });
    const body = await (await unread.post("/tasks", { title: "ゼミ発表のスライド" })).json<TaskWithTree>();
    expect(body).toMatchObject({ decompose_failed: false, fm_task_questions: [] });
    expect(unread.modelInput().system).toContain("questions は空の配列にします。");
    const { task } = openTask();
    const clash = setup({ rows: [task], answer: asking });
    clash.model.mockImplementationOnce(async (url, init) => {
      clash.questions.push(question(task, { closed_at: now }));
      return (await clash.model.getMockImplementation()?.(url, init)) ?? new Response(null, { status: 500 });
    });
    const saved = await (await clash.post(`/tasks/${task.id}/decompose`, { force: true })).json<TaskWithTree>();
    expect(saved.decompose_failed).toBe(false);
    expect(clash.questions).toHaveLength(1);
  });
});

describe("質問に答える", () => {
  it.each([
    [{ option: 1 }, "10枚前後"], [{ text: " 15枚くらい " }, "15枚くらい"],
  ])("%j で答えると保存し、確定済みの節を保ったまま答えを渡して分け直す", async (input, answer) => {
    const { task, own } = openTask();
    const asked = question(task);
    const other = question(task, { position: 1, question: start.text, options: start.options });
    const state = setup({ rows: [task], questions: [asked, other], answer: { ...slides, nodes: [action("a", "図を10枚ぶん描く")] } });
    const response = await state.post(`/tasks/${task.id}/questions/${asked.id}/answer`, input);
    expect(response.status).toBe(200);
    const body = await response.json<TaskWithTree>();
    expect(asked).toMatchObject({ answer, closed_at: expect.any(String) as string });
    expect(body.fm_task_questions.map(q => q.id)).toEqual([other.id]);
    expect(body.decompose_failed).toBe(false);
    expect(body.fm_task_nodes.map(n => n.title)).toEqual(["紙に流れを書く", "図を10枚ぶん描く"]);
    expect(body.fm_task_nodes[0]).toMatchObject({ id: own.id, origin: "user" });
    const { system, input: modelInput } = state.modelInput();
    expect(sent.parse(modelInput).answers).toEqual([{ question: count.text, answer }]);
    expect(modelInput).toMatchObject({ fixed: [{ title: "紙に流れを書く" }] });
    expect(system).toMatch(/answers は本人がこのタスクについて答えた内容です。.*最初に着手する行動.*順序.*答えに合わせます/u);
    expect(system).toContain("questions は空の配列にします。");
    expect(state.model).toHaveBeenCalledOnce();
  });

  it("答えずに閉じると、分け直さずに未回答の一覧から外す", async () => {
    const { task } = openTask();
    const asked = question(task);
    const state = setup({ rows: [task], questions: [asked] });
    const response = await state.post(`/tasks/${task.id}/questions/${asked.id}/answer`, { dismiss: true });
    expect(await response.json()).toMatchObject({ fm_task_questions: [] });
    expect(asked).toMatchObject({ answer: null, closed_at: expect.any(String) as string });
    expect(state.model).not.toHaveBeenCalled();
  });

  it("分け直しに失敗しても答えは残し、元の木と失敗の印を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { task } = openTask();
    const asked = question(task);
    const state = setup({ rows: [task], questions: [asked] });
    state.model.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const response = await state.post(`/tasks/${task.id}/questions/${asked.id}/answer`, { option: 0 });
    expect(await response.json()).toMatchObject({
      decompose_failed: true, fm_task_questions: [], fm_task_nodes: [{ title: "紙に流れを書く" }, { title: "見出しを並べる" }],
    });
    expect(asked.answer).toBe("5枚まで");
    await state.post(`/tasks/${task.id}/decompose`, {});
    const retried = state.model.mock.calls.at(-1)?.[1].body;
    expect(typeof retried === "string" && retried.includes("5枚まで")).toBe(true);
  });

  it.each([
    [{ option: 3 }, 422, "invalid_option"], [{ option: 4 }, 400, undefined], [{ text: "" }, 400, undefined],
    [{ text: "頭痛がするので少なめ" }, 422, "invalid_answer"], [{ text: "30分で終わる量にする" }, 422, "invalid_answer"],
    [{ text: "あ".repeat(41) }, 400, undefined], [{ text: "改行\nあり" }, 400, undefined], [{}, 400, undefined],
    [{ option: 0, text: "両方" }, 400, undefined], [{ dismiss: false }, 400, undefined],
  ])("不正な答え %j は保存しない", async (input, status, error) => {
    const { task } = openTask();
    const asked = question(task);
    const state = setup({ rows: [task], questions: [asked] });
    const response = await state.post(`/tasks/${task.id}/questions/${asked.id}/answer`, input);
    expect(response.status).toBe(status);
    if (error) expect(await response.json()).toEqual({ error });
    expect(asked.closed_at).toBeNull();
    expect(state.model).not.toHaveBeenCalled();
  });

  it("閉じた質問・別のタスクの質問・完了したタスクの質問には答えられない", async () => {
    const { task } = openTask();
    const done = taskRow({ status: "done", completed_at: now });
    const closed = question(task, { answer: "5枚まで", closed_at: now });
    const finished = question(done);
    const state = setup({ rows: [task, done], questions: [closed, finished] });
    const answer = (taskId: string, id: string) => state.post(`/tasks/${taskId}/questions/${id}/answer`, { option: 1 });
    expect((await answer(task.id, closed.id)).status).toBe(404);
    expect((await answer(task.id, finished.id)).status).toBe(404);
    expect((await answer(crypto.randomUUID(), finished.id)).status).toBe(404);
    const late = await answer(done.id, finished.id);
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: "task_changed" });
    expect(closed.answer).toBe("5枚まで");
    expect(finished.closed_at).toBeNull();
    expect(state.model).not.toHaveBeenCalled();
  });

  it("同時に答えたときは先に閉じた方だけが通る", async () => {
    const { task } = openTask();
    const asked = question(task);
    const state = setup({ rows: [task], questions: [asked], answer: slides });
    const first = await state.post(`/tasks/${task.id}/questions/${asked.id}/answer`, { option: 0 });
    expect(first.status).toBe(200);
    task.fm_task_questions = [{ id: asked.id, question: asked.question, options: asked.options, position: 0 }];
    const second = await state.post(`/tasks/${task.id}/questions/${asked.id}/answer`, { option: 2 });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "question_closed" });
    expect(asked.answer).toBe("5枚まで");
  });
});

describe("本人の過去の答え", () => {
  it("同意があれば、同じ種類の別のタスクで選んだ答えを文脈に入れ、健康に触れる答えは除く", async () => {
    const answers = [
      { question: count.text, answer: "10枚前後" }, { question: " スライドは何枚くらい？", answer: "5枚まで" },
      { question: "練習は誰とする？", answer: "通院のあとで一人で" }, { question: start.text, answer: "構成から" },
    ];
    const state = setup({ answer: slides, context: { answers } });
    await state.post("/tasks", { title: "ゼミ発表のスライド", kind: "slides" });
    const input = z.object({ context: z.object({ answers: z.unknown() }) }).parse(state.modelInput().input);
    expect(input.context.answers).toEqual([answers[0], answers[3]]);
    const { system } = state.modelInput();
    expect(system).toMatch(/context\.answers .*今回も当てはまる答え.*聞き直さず.*way .*最初に着手する行動.*順序に反映します/u);
    expect(system).toContain("始め方の指定がなければ、レポートは課題の条件・提出方法から始めます");
    const query = state.queries.find(q => q.startsWith("fm_task_questions?") && q.includes("fm_tasks.kind"));
    expect(query).toContain("answer=not.is.null");
    expect(query).toContain("fm_tasks.kind=eq.slides");
    expect(query).toMatch(/task_id=neq\.[0-9a-f-]{36}/u);
  });

  it("種類が未定、または同意が無ければ、過去の答えを読まない", async () => {
    const unknown = setup({ context: { answers: [{ question: count.text, answer: "10枚前後" }] } });
    await unknown.post("/tasks", { title: "ゼミ発表のスライド" });
    const refused = setup({ answer: slides });
    await refused.post("/tasks", { title: "ゼミ発表のスライド", kind: "slides" });
    for (const state of [unknown, refused]) {
      expect(state.queries.some(q => q.includes("fm_tasks.kind"))).toBe(false);
      expect(state.modelInput().input).not.toHaveProperty("context");
    }
  });
});
