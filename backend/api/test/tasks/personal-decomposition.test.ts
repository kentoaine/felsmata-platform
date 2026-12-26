import type { TaskKind } from "@felsmata/rhythm";
import { afterEach, expect, it, vi } from "vitest";
import type { TaskWithTree } from "../../src/models";
import { fakeNode, project } from "./fake-task-tree";
import { action, goal, now, setup, simple, taskRow } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function past(kind: TaskKind, title: string, quantity: number | null = null) {
  return taskRow({ title, kind, status: "done", completed_at: now, quantity });
}

function finished(task: TaskWithTree, key: string, actions: string[], origin: "ai" | "user" = "ai") {
  const phase = fakeNode(task, key, { is_action: false, done_criteria: "揃った", phase_key: key, done_at: now });
  for (const title of actions) fakeNode(task, title, { parent_id: phase.id, origin, done_at: now });
  project(task);
  return phase;
}

function answer(kind: TaskKind, phase: string, title: string) {
  return { ...simple, kind, goal: "指定の箇所が整っている", questions: [], nodes: [
    goal("g", "今回の作業", null, phase), action("a", title, "g", { minutes: 20 }),
  ] };
}

it("字幕だけの動画では本人が分けた字幕の単位を使い、カットや別種類の作業を参考にしない", async () => {
  const video = past("youtube", "YouTube動画を編集");
  finished(video, "cut", ["冒頭のカットを組む"], "user");
  finished(video, "telop", ["話者ごとに字幕を合わせる", "字幕の改行を整える"], "user");
  const other = past("reel", "YouTube動画の字幕だけ直す");
  finished(other, "telop", ["リール用の配置に変える"], "user");
  const state = setup({ rows: [other, video], context: {}, answer: answer("youtube", "telop", "字幕の誤字を直す") });
  const saved = await (await state.post("/tasks", { title: "YouTube動画の字幕だけ直す" })).json<TaskWithTree>();
  expect(saved.decompose_failed).toBe(false);
  expect(state.modelInput().input).toMatchObject({
    phases: [{ key: "telop" }], context: {
      past: [{ title: video.title, own: ["話者ごとに字幕を合わせる", "字幕の改行を整える"] }],
      granularity: [{ phaseKey: "telop", actions: 2 }],
    },
  });
  expect(JSON.stringify(state.modelInput().input)).not.toMatch(/冒頭のカット|リール用の配置/u);
});

it("SNSの下書きでは過去の公開や一括完了を除き、取り消した手順のうち再び使ったものは除外しない", async () => {
  const social = past("social_post", "SNS投稿を作成");
  const draft = finished(social, "draft", ["告知の要点を先に書く", "関係先を列挙する"], "user");
  const bulk = social.fm_task_nodes.find(n => n.title === "関係先を列挙する");
  Object.assign(social, { completed_step_ids: [bulk?.id] });
  finished(social, "publish", ["投稿ボタンを押す"]);
  const archived = ["告知の要点を先に書く", "宣伝用のタグを作る"].map((title, position) => ({
    id: crypto.randomUUID(), task_id: social.id, parent_id: draft.id, title, position,
    is_action: true, origin: "ai", done_at: null, archived_at: now,
  }));
  const answers = [{ question: "公開する？", answer: "投稿する" }];
  const state = setup({ rows: [social], context: { archived, answers }, answer: answer("social_post", "draft", "投稿文を下書きに保存する") });
  await state.post("/tasks", { title: "SNS投稿は下書きだけ" });
  expect(state.modelInput().input).toMatchObject({ phases: [{ key: "draft" }], context: {
    past: [{ did: ["告知の要点を先に書く"], removed: ["宣伝用のタグを作る"] }],
  } });
  expect(JSON.stringify(state.modelInput().input)).not.toMatch(/投稿ボタンを押す/u);
  expect(state.modelInput().input).not.toHaveProperty("context.granularity");
  expect(state.modelInput().input).not.toHaveProperty("context.answers");
});

it("課題の初回は工程表を使い、同じ量で完了した行動の数が繰り返し一致すると目安を渡す", async () => {
  const first = past("coursework", "授業の小課題A", 1);
  const second = past("coursework", "授業の小課題B", 1);
  for (const row of [first, second]) finished(row, "answer", ["回答欄を埋める"]);
  const create = async (rows: TaskWithTree[], quantity: number) => {
    const state = setup({ rows, context: {}, answer: answer("coursework", "answer", "回答を記入する") });
    await state.post("/tasks", { title: "授業の小課題Cは回答だけ", quantity, kind: "coursework" });
    return state.modelInput().input;
  };
  expect(await create([], 1)).toMatchObject({ phases: [{ key: "requirements" }, { key: "answer" }] });
  expect(await create([first], 1)).not.toHaveProperty("context.granularity");
  expect(await create([first, second], 1)).toHaveProperty("context.granularity", [{ phaseKey: "answer", actions: 1 }]);
  expect(await create([first, second], 6)).not.toHaveProperty("context.granularity");
});

it("進捗の入力だけでも本人の節になるため、単発の途中記録を工程の変更として学習しない", async () => {
  const report = past("progress", "ゼミの進捗報告");
  const phase = finished(report, "build", []);
  fakeNode(report, "前回との違いをまとめる", { origin: "user", parent_id: phase.id, progress_percent: 75, done_at: now });
  project(report);
  const state = setup({ rows: [report], context: {}, answer: answer("progress", "build", "図を貼る") });
  await state.post("/tasks", { title: "ゼミの進捗報告" });
  const { input } = state.modelInput();
  expect(input).toHaveProperty("context.past.0.did", ["前回との違いをまとめる"]);
  expect(input).not.toHaveProperty("context.past.0.own");
  expect(input).not.toHaveProperty("context.granularity");
  expect(JSON.stringify(input)).not.toContain("progress_percent");
});

it("本人が直した工程でも識別子・計測値を含む行動は送らず、残った一部の件数から分け方を決めない", async () => {
  const report = past("seminar", "論文紹介");
  finished(report, "read", ["図を読む", "タスクID=" + report.id, "SpO2=97"], "user");
  const state = setup({ rows: [report], context: {}, answer: answer("seminar", "read", "図を読み取る") });
  await state.post("/tasks", { title: "論文紹介" });
  const { input } = state.modelInput();
  expect(input).toHaveProperty("context.past.0.did", ["図を読む"]);
  expect(input).not.toHaveProperty("context.granularity");
  expect(JSON.stringify(input)).not.toMatch(/タスクID|SpO2/u);
  expect(JSON.stringify(input)).not.toContain(report.id);
});

it("ゼミの論文紹介では紛らわしい進捗報告と、空の木より本人が完了した同種の木を選ぶ", async () => {
  const title = "ゼミの論文紹介";
  const empty = past("seminar", title);
  const diff = past("progress", title);
  finished(diff, "build", ["前回との比較表を作る"]);
  const seminar = past("seminar", "輪講資料");
  finished(seminar, "build", ["主張に合う図を選ぶ", "引用を記す"], "user");
  const state = setup({ rows: [empty, diff, seminar], context: {}, answer: answer("seminar", "build", "図を貼る") });
  await state.post("/tasks", { title });
  expect(state.modelInput().input).toMatchObject({ context: {
    past: [{ title: seminar.title, did: ["主張に合う図を選ぶ", "引用を記す"] }],
    granularity: [{ phaseKey: "build", actions: 2 }],
  } });
});

it.each([
  { consent: true, reason: "not_feeling", smaller: true },
  { consent: false, reason: "not_feeling", smaller: false },
  { consent: true, reason: "no_time", smaller: false },
  { consent: true, reason: "wrong_place", smaller: false },
])("課題の分け直しでは見送りの理由を渡さず対象工程だけを小さくする %j", async ({ consent, reason, smaller }) => {
  const task = taskRow({ title: "授業の小課題は回答だけ", kind: "coursework", due_at: now });
  const phase = fakeNode(task, "回答", { is_action: false, done_criteria: "回答が揃う", phase_key: "answer" });
  const pending = fakeNode(task, "以前の回答手順", { parent_id: phase.id });
  const started = fakeNode(task, "参考箇所を選ぶ", { progress_percent: 50, origin: "user" });
  project(task);
  const state = setup({ rows: [task], context: { consent }, answer: answer("coursework", "answer", "最初の欄に記入する") });
  const history = vi.spyOn(state.db, "selectAll").mockResolvedValue(Array.from({ length: 3 }, (_, i) => ({
    taskId: task.id, actionId: pending.id, kind: "not_now", reason, at: Date.now() - i * 60_000, load: "normal",
  })));
  const result = await (await state.post(`/tasks/${task.id}/decompose`, { force: true })).json<TaskWithTree>();
  expect(result).toMatchObject({ decompose_failed: false, due_at: now });
  expect(result.fm_task_nodes.find(n => n.id === started.id)?.progress_percent).toBe(50);
  const { input } = state.modelInput();
  if (smaller) expect(input).toHaveProperty("context.smallerFirst", ["answer"]);
  else expect(input).not.toHaveProperty("context.smallerFirst");
  if (!consent) expect(history).not.toHaveBeenCalled();
  expect(JSON.stringify(input)).not.toMatch(/以前の回答手順|active_seconds|not_feeling|no_time|wrong_place|progress_percent/u);
  expect(JSON.stringify(input)).not.toContain(pending.id);
});
