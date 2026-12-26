import { TASK_KIND_TABLE, taskKindSpec, type TaskKind } from "@felsmata/rhythm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { confirmedAnswer } from "../../src/calls/call-questions";
import { buildDayPlan } from "../../src/planning/day-plan";
import type { TaskWithTree } from "../../src/models";
import { spokenCounts, taskFromSpeech, writtenQuantity } from "../../src/tasks/task-kind-text";
import { checkedQuestions } from "../../src/tasks/task-questions";
import { studentDay } from "../planning/student-day";
import { action, goal, modelResult, setup, simple } from "./task-tree-api";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const input = z.object({ kind: z.string().nullable(), phases: z.object({ key: z.string() }).array() });
async function add(title: string, kind: TaskKind, details: object = {}) {
  const state = setup({ answer: { ...simple, goal: "今回の作業が済む", nodes: [action("a", "指示を確認する")], kind } });
  const body = await (await state.post("/tasks", { title, ...details })).json<TaskWithTree>();
  expect(body).toMatchObject({ kind, decompose_failed: false, due_at: null });
  expect(body.planned_at ?? null).toBeNull();
  expect(body.fm_task_questions).toEqual([]);
  const sent = input.parse(state.modelInput().input);
  expect(sent.kind).toBe(kind);
  expect(state.modelInput().input).not.toHaveProperty("templates");
  return sent.phases.map(phase => phase.key);
}

describe("題名だけで始める作業", () => {
  it.each([
    ["YouTubeの動画制作", "youtube"], ["ＹｏｕＴｕｂｅ 動画の編集", "youtube"],
    ["インスタのリール作成", "reel"], ["YouTubeショートを編集", "reel"],
    ["インスタのリールの投稿文だけ", "social_post"], ["SNS投稿を予約", "social_post"],
    ["LMSの小課題に回答", "coursework"], ["授業課題のワークシート", "coursework"],
    ["実験レポートのグラフと考察", "lab_report"], ["演習問題を解くレポート", "problemset"],
    ["流体の計算課題を5問", "problemset"], ["SNSの効果についてのレポート 2,000字", "report"],
    ["試験2科目の復習", "exam"], ["演習問題で期末試験の対策", "exam"],
    ["ゼミで紹介する論文のスライド", "seminar"], ["研究の進捗報告スライド", "progress"],
    ["ゼミの論文紹介の発表練習だけ", "rehearsal"],
  ] as const)("%s の工程だけを使う", async (title, kind) => {
    expect((await add(title, kind)).length).toBeGreaterThan(0);
  });

  it("本人が選んだ種類を優先し、完了の基準で用途が分かれば聞かない", async () => {
    await add("ゼミの進捗報告", "slides", { kind: "slides" });
    await add("ゼミの発表資料", "seminar", { goal: "指定論文の手法と結果を紹介できる" });
    await add("授業課題", "lab_report", { goal: "実験データをもとに考察を書き終える" });
  });

  it.each([
    "YouTubeで講義を見る", "SNSの運用について相談", "動画編集ソフトを買う", "試験会場への行き方を調べる",
    "ゼミの発表用試料を運ぶ", "ゼミの発表試料を測定する", "実験用の試料", "ゼミの発表用試料を準備", "見学するゼミ発表",
  ])(
    "%s から作業の種類を決めない", async title => {
      const state = setup();
      await state.post("/tasks", { title });
      expect(state.modelInput().input).toMatchObject({ kind: null, templates: expect.any(Array) as unknown });
      expect(state.modelInput().input).not.toHaveProperty("commonSteps");
      expect(state.questions).toHaveLength(0);
    },
  );

  it.each([
    ["リールの字幕だけ直す", "reel", ["telop"]],
    ["YouTubeに投稿する動画の字幕だけ直す", "youtube", ["telop"]],
    ["インスタに投稿するリールのカットだけ", "reel", ["cut"]],
    ["YouTubeに投稿する動画の書き出しだけ", "youtube", ["review"]],
    ["YouTubeの修正と納品だけ", "youtube", ["revise"]],
    ["インスタの投稿文だけ作る", "social_post", ["draft"]],
    ["SNS投稿を下書きまで", "social_post", ["draft"]],
    ["SNS投稿は下書きだけ。確認依頼は不要", "social_post", ["draft"]],
    ["インスタ投稿の下書きだけ、予約投稿はしない", "social_post", ["draft"]],
    ["インスタの投稿文はできたので予約だけ", "social_post", ["preview", "publish"]],
    ["SNS投稿を作成", "social_post", ["draft", "preview"]],
    ["SNS投稿、確認を依頼してから予約投稿", "social_post", ["draft", "preview", "review", "publish"]],
    ["SNSに告知を投稿する", "social_post", ["draft", "preview", "publish"]],
    ["LMSの課題を提出するだけ", "coursework", ["submit"]],
    ["授業課題は回答だけ", "coursework", ["requirements", "answer"]],
  ] as const)("%s には担当外の工程を渡さない", async (title, kind, phases) => {
    expect(await add(title, kind)).toEqual(phases);
  });

  it("済んだカットや持ち込みの許可がない資料は工程にしない", async () => {
    expect(await add("YouTubeの編集、カット済み", "youtube")).not.toContain("cut");
    expect(await add("試験勉強、持ち込み不可", "exam")).not.toContain("sheet");
    expect(await add("2つの試験に向けて復習", "exam")).not.toContain("sheet");
    expect(await add("試験勉強、A4一枚持ち込み可", "exam")).toContain("sheet");
  });

  it.each([
    ["SNS投稿文だけ", "social_post", "公開予約する", null],
    ["SNS投稿は下書きだけ", "social_post", "投稿予約を設定する", null],
    ["SNS投稿は下書きだけ", "social_post", "予約投稿を設定する", null],
    ["SNS投稿は下書きだけ", "social_post", "投稿ボタンを押す", null],
    ["SNS投稿は下書きだけ", "social_post", "確認用の原稿を担当者に送る", null],
    ["YouTubeに投稿する動画の字幕だけ直す", "youtube", "動画を投稿する", null],
    ["リールの字幕だけ直す", "reel", "完成した動画を納品する", null],
    ["YouTubeのカットだけ", "youtube", "動画の字幕を入れる", null],
    ["YouTubeのテロップだけ", "youtube", "動画のカット編集をする", null],
    ["SNS投稿の下書きだけ", "social_post", "設定を済ませる", "publish"],
    ["YouTubeの編集", "youtube", "サムネイルを作る", null],
    ["リール動画の編集", "reel", "動画を公開する", null],
    ["試験勉強、持ち込み不可", "exam", "持ち込み資料を清書する", null],
  ] as const)("%s にモデルが余分な工程を足しても保存しない", async (title, kind, extra, phase) => {
    const nodes = [goal("g", "仕上げ", null, phase), action("a", extra, "g")];
    const state = setup({ answer: { ...simple, kind, nodes } });
    const task = await (await state.post("/tasks", { title })).json<TaskWithTree>();
    expect(task.fm_task_nodes.map(node => node.title)).not.toContain(extra);
    expect(task.fm_task_nodes.some(n => n.is_action)).toBe(true);
  });

  it.each([
    ["YouTubeの納品だけ", "youtube", "revise", "指定先に納品する"],
    ["リールの編集は初稿まで", "reel", "review", "初稿を提出する"],
    ["授業課題を提出するだけ", "coursework", "submit", "回答を提出する"],
  ] as const)("%s で引き受けた提出は本人の一歩だけにする", async (title, kind, phase, step) => {
    const nodes = [goal("g", "提出結果の確認", null, phase), action("a", step, "g", { aiAssist: "prep" })];
    const state = setup({ answer: { ...simple, kind, goal: "提出が済んでいる", nodes } });
    const task = await (await state.post("/tasks", { title })).json<TaskWithTree>();
    expect(task.decompose_failed).toBe(false);
    expect(task.fm_task_nodes.filter(n => n.is_action)).toMatchObject([{ title: step, ai_assist: "none" }]);
  });

  it("下書きを保存したら、同じ質問の文や選択肢にある公開・予約・日時は切り離す", async () => {
    const keep = { text: "いつもの文体を使う？", options: ["ですます調", "常体"] };
    const state = setup({ answer: { ...simple, goal: "下書きが保存されている", kind: "social_post",
      nodes: [action("a", "投稿文を整える")], questions: [
        { text: "投稿予約を設定するのはいつ？", options: ["午前中", "午後"] },
        { text: "予約投稿を設定する？", options: ["する", "しない"] },
        { text: "次にすることは？", options: ["下書きを保存する", "投稿予約を設定する"] }, keep,
      ] } });
    const task = await (await state.post("/tasks", { title: "SNS投稿は下書きだけ" })).json<TaskWithTree>();
    expect(task.decompose_failed).toBe(false);
    expect(task.fm_task_questions.map(q => q.question)).toEqual([keep.text]);
  });

  it.each(["本人が投稿する", "投稿予約を設定する", "予約投稿を設定する", "投稿ボタンを押す"])("%s をAIの下準備で済ませない", async publish => {
    const nodes = [action("a", "本文を下書きする", null, { aiAssist: "prep" }),
      action("b", publish, null, { aiAssist: "prep" })];
    const state = setup({ answer: { ...simple, goal: "投稿の表示を確認済み", kind: "social_post", nodes } });
    const task = await (await state.post("/tasks", { title: "SNSに告知を投稿する" })).json<TaskWithTree>();
    expect(task.fm_task_nodes.map(n => n.ai_assist)).toEqual(["prep", "none"]);
  });
});

describe("本人だけが決める分岐", () => {
  it.each([
    ["ゼミの発表試料", "研究の進捗です", "進捗報告"],
    ["ゼミ発表", "進捗の方で", "進捗報告"],
    ["ゼミ発表の準備。", "論文の紹介でお願いします", "論文紹介"],
    ["力学のレポート", "演習問題です", "設問を解く"],
    ["実習のレポート", "実験レポートで", "実験と考察"],
    ["授業のレポート", "文章レポートです", "文章で論じる"],
  ])("「%s」への短い返事「%s」は質問と回答候補が合う時だけ認める", async (title, reply, answer) => {
    const state = setup();
    const task = await (await state.post("/tasks", { title })).json<TaskWithTree>();
    const [question] = task.fm_task_questions;
    if (!question) throw new Error("missing question");
    const asked = { ...question, task_id: task.id };
    const option = asked.options.indexOf(answer);
    const voice = { option, text: null, line: 0 };
    const lines = ["本人: " + reply];
    expect(confirmedAnswer(asked, voice, lines)).toBe(answer);
    expect(confirmedAnswer(asked, { ...voice, option: (option + 1) % 3 }, lines)).toBeUndefined();
    expect(confirmedAnswer(asked, voice, [...lines, "本人: やっぱり保留"])).toBeUndefined();
    expect(confirmedAnswer(asked, voice, ["本人: " + reply + "かも"])).toBeUndefined();
  });

  it.each([
    ["レポートを書く", "実験と考察", "lab_report", "figures"],
    ["ゼミの発表資料を作る", "進捗報告", "progress", "diff"],
    ["力学のレポート", "設問を解く", "problemset", "solve"],
    ["力学のレポート", "実験と考察", "lab_report", "figures"],
    ["力学のレポート", "文章で論じる", "report", "outline"],
    ["ゼミの発表資料", "論文紹介", "seminar", "read"],
    ["ゼミの発表資料", "進捗報告", "progress", "diff"],
    ["ゼミ発表のスライド", "論文紹介", "seminar", "read"],
    ["ゼミの発表試料", "論文紹介", "seminar", "read"],
    ["研究室のゼミ発表の準備", "進捗報告", "progress", "diff"],
    ["ゼミ発表", "進捗報告", "progress", "diff"],
    ["動画制作", "縦型ショート", "reel", "telop"],
  ] as const)("%s は共通の準備から始まり、「%s」の回答で固有の工程に変わる", async (title, answer, kind, phase) => {
    const state = setup();
    const task = await (await state.post("/tasks", { title })).json<TaskWithTree>();
    expect(task.kind).toBeNull();
    expect(task.fm_task_nodes.filter(n => n.is_action).length).toBeGreaterThan(0);
    expect(task.fm_task_questions).toHaveLength(1);
    const [question] = task.fm_task_questions;
    if (!question) throw new Error("missing choice");
    expect(question.options).toContain(answer);
    expect(question.question).not.toMatch(/時刻|何時|何分/u);
    state.model.mockClear();
    state.model.mockResolvedValueOnce(modelResult({ ...simple, kind, nodes: [
      goal("g", "対象を確認する", null, phase), action("a", "指定の箇所を開く", "g"),
    ] }));
    const after = await (await state.post("/tasks/" + task.id + "/questions/" + question.id + "/answer",
      { option: question.options.indexOf(answer) })).json<TaskWithTree>();
    expect(after).toMatchObject({ kind, decompose_failed: false, fm_task_questions: [] });
    expect(after.fm_task_nodes[0]?.phase_key).toBe(phase);
    expect(state.modelInput().input).toMatchObject({ kind, answers: [{ question: question.question, answer }] });
    expect(state.questions).toHaveLength(1);
  });

  it("発表試料という題名のまま、通話やモデルの推測で資料の種類と枚数を決めない", async () => {
    const title = "ゼミの発表試料";
    const item = { title, goal: null, kind: "slides" as const, quantity: 20, actionCount: null };
    expect(taskFromSpeech(item, title, false, spokenCounts(title))).toMatchObject({ kind: null, quantity: null });
    const state = setup({ answer: { ...simple, kind: "slides" } });
    const task = await (await state.post("/tasks", { title })).json<TaskWithTree>();
    expect(task).toMatchObject({ title, kind: null, due_at: null });
    expect(task.fm_task_nodes.map(n => n.title)).toEqual(["ゼミの案内で発表に必要なものを確かめる"]);
    expect(state.model).not.toHaveBeenCalled();
    expect(task.fm_task_questions).toHaveLength(1);
  });

  it("未回答で分け直しても横動画に決めず、進んだ作業を残して本人が選んだ縦動画にする", async () => {
    const state = setup({ answer: { ...simple, kind: "youtube" } });
    const task = await (await state.post("/tasks", { title: "動画編集" })).json<TaskWithTree>();
    const [question] = task.fm_task_questions;
    const own = state.rows[0]?.fm_task_nodes[0];
    if (!question || !own) throw new Error("missing initial choice or step");
    Object.assign(own, { origin: "user", progress_percent: 50 });
    state.model.mockClear();
    const url = "/tasks/" + task.id;
    const same = await (await state.post(url + "/decompose", { force: true })).json<TaskWithTree>();
    expect(same.kind).toBeNull();
    expect(same.fm_task_questions).toEqual([question]);
    expect(same.fm_task_nodes.map(n => n.id)).toEqual(task.fm_task_nodes.map(n => n.id));
    expect(state.model).not.toHaveBeenCalled();
    state.model.mockResolvedValueOnce(modelResult({ ...simple, kind: "reel", nodes: [
      goal("g", "テロップ", null, "telop"), action("a", "縦画面に合わせる", "g"),
    ] }));
    const after = await (await state.post(url + "/questions/" + question.id + "/answer",
      { option: question.options.indexOf("縦型ショート") })).json<TaskWithTree>();
    expect(state.modelInput().input).toMatchObject({ kind: "reel" });
    expect(after).toMatchObject({ kind: "reel", decompose_failed: false, fm_task_questions: [] });
    expect(after.fm_task_nodes.find(n => n.id === own.id)?.progress_percent).toBe(50);
  });

  it("時刻・曜日の選択を求めない", () => {
    const valid = { text: "どこから始める？", options: ["初稿", "修正"] };
    const bad = ["何時から始める？", "作業の時間帯は？", "何曜日がいい？", "開始時刻を選んで", "始めるのはいつ？"]
      .map(text => ({ text, options: ["一緒", "別々"] }));
    expect(checkedQuestions([...bad, { text: "どっちにする？", options: ["9時", "10時"] },
      { text: "どちらがいい？", options: ["午前中", "午後"] }, valid]))
      .toEqual([{ question: valid.text, options: valid.options }]);
  });

  it.each(["usual", "very_short", "unknown"] as const)("ゼミの分岐、途中記録、今日の休止まで、先の締切に向けた残りだけを配る %s", async rest => {
    const state = setup();
    const dueAt = "2026-12-24T17:00:00+09:00";
    const initial = await (await state.post("/tasks", { title: "ゼミの発表資料", dueAt })).json<TaskWithTree>();
    const [question] = initial.fm_task_questions;
    if (!question) throw new Error("missing choice");
    const nodes = taskKindSpec("progress").phases.flatMap(({ key, name, steps }) => [
      goal(key, name, null, key), action("do_" + key, steps[0] ?? name, key, { splittable: true }),
    ]);
    state.model.mockResolvedValueOnce(modelResult({ ...simple, kind: "progress", goal: "相談したいことを説明できる", nodes }));
    const response = await state.post("/tasks/" + initial.id + "/questions/" + question.id + "/answer",
      { option: question.options.indexOf("進捗報告") });
    const task = await response.json<TaskWithTree>();
    expect(task).toMatchObject({ kind: "progress", decompose_failed: false });
    expect(task.planned_at ?? null).toBeNull();
    const actions = task.fm_task_nodes.filter(n => n.is_action);
    const [first] = actions;
    if (!first) throw new Error("missing first action");
    expect(first.title).toContain("前回");
    const day = { ...studentDay("09:00", rest), future: { through: "2026-12-28", busy: [] } };
    const before = await buildDayPlan({ ...day, tasks: [task] });
    const saved = await state.patch("/nodes/" + first.id, { progressPercent: 50 });
    expect(saved.status).toBe(200);
    const updated = await saved.json<TaskWithTree>();
    expect(updated.fm_task_nodes.find(n => n.id === first.id)).toMatchObject({ progress_percent: 50, done_at: null });
    const declined = actions.map(node => ({ actionId: node.id, until: "2026-12-08T04:00:00+09:00" }));
    const after = await buildDayPlan({ ...day, tasks: [updated], declined });
    const original = before.spread?.[0], plan = after.spread?.[0];
    if (!original || !plan) throw new Error("missing projection");
    expect(plan.remainingMinutes).toBeLessThan(original.remainingMinutes);
    expect(plan.remainingActions).toBe(actions.length);
    expect(plan.days.some(d => d.date >= "2026-12-14")).toBe(true);
    expect(plan.days.every(d => d.date > "2026-12-07" && d.date <= "2026-12-24")).toBe(true);
    expect(plan.days.reduce((sum, d) => sum + d.minutes, 0)).toBe(plan.remainingMinutes);
    expect(plan.dueAt).toBe(original.dueAt);
    expect(plan.unplacedMinutes).toBe(0);
    expect(after.nextAction).toBeNull();
  });

  it.each(["全10問のうち3問", "10問中の3問", "3問（全10問）", "１０問中３問"])("%s は対象の量だけを使う", range => {
    const title = "力学のレポート";
    const goal = "演習問題" + range + "を解いて考察を2000字書く";
    const item = { title, goal, actionCount: null, kind: "report" as const, quantity: 2000 };
    expect(writtenQuantity("problemset", goal)).toBe(3);
    expect(taskFromSpeech(item, goal, true, spokenCounts(goal))).toMatchObject({ kind: "problemset", quantity: 3 });
    expect(taskFromSpeech({ ...item, kind: "problemset", quantity: 10 }, goal, false, spokenCounts(goal)).quantity).toBe(3);
    expect(spokenCounts(goal)({ ...item, kind: "problemset", quantity: 10 }).quantity).toBeNull();
  });

  it("複数の量が並んでも対象が分からないなら最大値を採らない", () => {
    expect(writtenQuantity("problemset", "演習問題を3問か10問解く")).toBeNull();
    expect(writtenQuantity("problemset", "全10問のうち3問か5問")).toBeNull();
    expect(writtenQuantity("problemset", "3問を解いて3問を提出")).toBe(3);
    const title = "演習問題を3問か10問解く";
    const item = { title, goal: null, kind: "problemset" as const, quantity: 10, actionCount: null };
    expect(taskFromSpeech(item, title, false, spokenCounts(title)).quantity).toBeNull();
  });

  it("通話でも動画の用途を投稿依頼に読み替えない", () => {
    const title = "YouTubeに投稿する動画の字幕だけ直す";
    const item = { title, goal: null, kind: "youtube" as const, quantity: 1, actionCount: null };
    expect(taskFromSpeech(item, title + "、1本", true, spokenCounts(title + "、1本"))).toMatchObject({ kind: "youtube", quantity: 1 });
  });

  it("投稿の数と添付・コメントの件数、試験科目と授業回数を取り違えない", () => {
    expect(writtenQuantity("social_post", "SNS用に3投稿、画像5枚、コメント8件")).toBe(3);
    expect(writtenQuantity("social_post", "インスタ投稿用の返信4件")).toBeNull();
    expect(writtenQuantity("coursework", "課題2件、添付3件")).toBe(2);
    expect(writtenQuantity("exam", "試験2科目を復習する")).toBeNull();
    expect(writtenQuantity("problemset", "第3問を解き直す")).toBeNull();
    expect(spokenCounts("告知を２投稿、画像４枚")({ kind: "social_post", quantity: 2, actionCount: null }).quantity).toBe(2);
    expect(spokenCounts("第3問だけ")({ kind: "problemset", quantity: 3, actionCount: null }).quantity).toBeNull();
    expect(TASK_KIND_TABLE).toHaveLength(17);
  });
});
