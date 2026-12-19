import type { TaskWithTree } from "../src/models";
import { fakeNode, project } from "./fake-task-tree";
import { now, taskRow } from "./task-tree-api";

/** すべて架空の学生の用件・記憶・過去の木。実在の人物や記録は使わない。 */
const memory = (body: string, kind: "way" | "fact", minutesAgo: number) => ({
  id: crypto.randomUUID(), kind: "long", body, expires_at: null, context_kind: kind, context: null,
  created_at: new Date(Date.parse(now) - minutesAgo * 60_000).toISOString(),
});

export const memories = {
  paperFirst: memory("発表は先に紙へ流れを書いてからスライドを作る", "way", 1),
  figuresFirst: memory("スライドは図を先に作って、文字は最後に足す", "way", 2),
  referencesFirst: memory("レポートは参考文献を集めてから章立てを決める", "way", 3),
  draftThenFix: memory("文章は荒く最後まで書いてから直す", "way", 4),
  audioFirst: memory("動画は音声を先に整えてから映像を切る", "way", 5),
  smallCommits: memory("プログラムは動く最小の形を先に作り、あとから機能を足す", "way", 6),
  pastExams: memory("試験勉強は過去問を先に解いて、分からない所だけ講義資料に戻る", "way", 7),
  seminar: memory("ゼミは水曜3限。発表は1人20分で、質疑が10分ある", "fact", 8),
  seminarTemplate: memory("研究室の共有フォルダに発表スライドのひな形がある", "fact", 9),
  surveyCourse: memory("社会調査法の課題は学習管理システムに PDF で出す", "fact", 10),
  circle: memory("サークルの連絡は Discord の連絡チャンネルで行う", "fact", 11),
  readingGroup: memory("読書会は5人で、月に1回集まる", "fact", 12),
  statistics: memory("統計学の試験は持ち込み不可で、計算問題が中心", "fact", 13),
};

function done(title: string, kind: string | null, build: (task: TaskWithTree) => void) {
  const task = taskRow({ title, kind, status: "done", completed_at: now });
  build(task);
  project(task);
  return task;
}
const goal = (task: TaskWithTree, title: string) =>
  fakeNode(task, title, { is_action: false, done_criteria: `${title}が済んでいる`, done_at: now });
const did = (task: TaskWithTree, title: string, parent?: { id: string }, own = false) =>
  fakeNode(task, title, { parent_id: parent?.id ?? null, done_at: now, origin: own ? "user" : "ai" });

export const pastTasks = [
  done("中間発表のスライド", "slides", task => {
    const outline = goal(task, "構成");
    did(task, "紙に話の流れを書く", outline, true);
    did(task, "図を3つ描く", outline, true);
    const slides = goal(task, "スライド");
    did(task, "ひな形に図を貼る", slides);
    did(task, "図の下に一言ずつ足す", slides);
    did(task, "先輩に見てもらう", undefined, true);
  }),
  done("教育社会学の中間レポート", "report", task => {
    did(task, "参考文献を5本集める", undefined, true);
    did(task, "章立てを箇条書きにする");
    did(task, "荒く最後まで書く", undefined, true);
    did(task, "引用の形式をそろえる");
    did(task, "PDF にして提出する");
  }),
  done("新歓動画の編集", null, task => {
    did(task, "使う素材を1つのフォルダに集める");
    did(task, "ナレーションの音量をそろえる", undefined, true);
    did(task, "映像を音に合わせて切る");
    did(task, "書き出して Discord に貼る", undefined, true);
  }),
  done("輪講の日程調整", "coordination", task => {
    did(task, "候補日を3つ決める");
    did(task, "Discord で投票を作る", undefined, true);
    did(task, "決まった日を全員に伝える");
  }),
];

/** 本人が木から外した行動。配色やアニメーションの工程は要らないと判断した想定。 */
export const removedActions = [
  { task: pastTasks[0], title: "配色とフォントを選ぶ" },
  { task: pastTasks[0], title: "アニメーションを付ける" },
].flatMap(({ task, title }, position) => task ? [{
  id: crypto.randomUUID(), task_id: task.id, parent_id: null, title, is_action: true, position: 20 + position,
  done_at: null, origin: "ai", archived_at: now,
}] : []);

type Memory = typeof memories[keyof typeof memories];
export interface EvalCase {
  slug: string;
  task: { title: string; kind?: string; quantity?: number; goal?: string };
  category: string;
  /** Sarashina が題名に近いと返す想定の記憶。実際の順位は本番の埋め込みで確かめる。 */
  related: Memory[];
  /** 同じ種類の別のタスクで、本人が選択式の質問に答えた想定の内容。 */
  answers?: { question: string; answer: string }[];
}

const m = memories;
export const cases: EvalCase[] = [
  { slug: "report", task: { title: "社会調査法の期末レポート", kind: "report", quantity: 4000 }, category: "授業",
    related: [m.referencesFirst, m.surveyCourse, m.draftThenFix],
    answers: [{ question: "どこから始める？", answer: "参考文献集めから" }] },
  { slug: "slides", task: { title: "ゼミ発表のスライド", kind: "slides", quantity: 12 }, category: "ゼミ",
    related: [m.paperFirst, m.seminar, m.figuresFirst, m.seminarTemplate],
    answers: [{ question: "発表は誰に向ける？", answer: "研究室の中" }, { question: "原稿は用意する？", answer: "用意しない" }] },
  { slug: "video", task: { title: "サークル紹介動画の編集" }, category: "サークル", related: [m.audioFirst, m.circle] },
  { slug: "coordination", task: { title: "読書会の日程調整", kind: "coordination", quantity: 5 }, category: "サークル",
    related: [m.readingGroup, m.circle] },
  { slug: "bot", task: { title: "出欠確認 Bot の開発" }, category: "サークル", related: [m.smallCommits, m.circle] },
  { slug: "literature", task: { title: "輪講で読む論文の要約", kind: "literature" }, category: "ゼミ",
    related: [m.seminar, m.draftThenFix] },
  { slug: "exam", task: { title: "統計学の期末試験の勉強", kind: "exam" }, category: "授業", related: [m.pastExams, m.statistics],
    answers: [{ question: "範囲は全部やる？", answer: "過去問に出た所だけ" }] },
  { slug: "admin", task: { title: "奨学金の継続手続き", kind: "admin" }, category: "手続き", related: [] },
];
