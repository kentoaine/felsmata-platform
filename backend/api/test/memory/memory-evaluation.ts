import { scoreMemories, taskEmbeddingText } from "../../src/memory/memory-ranking";
import { embed } from "../../src/ai/sarashina";

const fact = (body: string) => ({ context_kind: "fact" as const, body });
const place = (body: string) => ({ context_kind: "place" as const, body });
const time = (body: string) => ({ context_kind: "time" as const, body });
const way = (body: string) => ({ context_kind: "way" as const, body });

type Example = { title: string; goal: string; memories: Parameters<typeof scoreMemories>[2] };
export const examples: Example[] = [
  {
    title: "星図のポスター", goal: "大判で印刷して掲示する", memories: [
      place("大判プリンターは工作室でだけ使える"), time("印刷の受付は平日の午前中"), fact("星図の絵はがきを集めている"),
    ]
  },
  {
    title: "読書会の発表", goal: "聞き手にあらすじを説明する", memories: [
      way("本の紹介は結末から逆にメモするとまとまる"), fact("読書会は初めて読む人が多い"), place("読書会の記念写真は中庭にある"),
    ]
  },
  {
    title: "水彩の作品を提出", goal: "絵を撮影しデータを送る", memories: [
      time("色を正しく写すなら午前の自然光がよい"), place("撮影用の白い台はアトリエにある"), fact("水彩の展覧会は秋にもある"),
    ]
  },
  {
    title: "展示の模型作り", goal: "木の部品を組み立てる", memories: [
      place("木工用の工具は工房から持ち出せない"), way("組み立て前に部品を番号順に並べる"), fact("模型の雑誌は毎月届く"),
    ]
  },
  {
    title: "朗読の録音", goal: "雑音を入れずに作品を録る", memories: [
      time("夕方は隣で楽器の練習があり録音を避けたい"), place("防音室では声を録りやすい"), fact("朗読会のしおりは青い"),
    ]
  },
  {
    title: "演習のレポート", goal: "集計表を引用して考察を書く", memories: [
      fact("演習の集計表は金曜の講義後に配布される"), way("考察は表の差が大きい列から読む"), fact("別の演習ではレポート用紙を使う"),
    ]
  },
  {
    title: "合唱の伴奏合わせ", goal: "鍵盤で通し練習をする", memories: [
      time("音楽室のピアノを予約できるのは水曜の午後"), way("伴奏は最後の小節から確認すると進む"), fact("合唱団の衣装は紺色"),
    ]
  },
  {
    title: "図書の返却", goal: "借りた大型本を窓口に戻す", memories: [
      fact("大型本は返却ポストに入らず窓口が必要"), time("図書窓口は週末だけ早く閉まる"), fact("電子図書の返却は自動"),
    ]
  },
  {
    title: "陶芸の仕上げ", goal: "器に絵付けをする", memories: [
      way("絵付けの前に試し焼きの見本を確認する"), place("絵付けの見本は窯の横の棚にある"), fact("陶芸展の入場券には器の絵がある"),
    ]
  },
  {
    title: "英語の面接練習", goal: "相手役と質疑応答を練習する", memories: [
      time("相手役と話せるのは火曜日の夕方"), place("声を出す練習には学習室の個室が向く"), fact("英語の辞書は緑の表紙"),
    ]
  },
];
export const corpus = examples.flatMap(item => item.memories);
export const embeddingCount = corpus.length + examples.length;
type Fetcher = NonNullable<Parameters<typeof embed>[4]>;
const settings = {
  SARASHINA_API_KEY: "{{secret:SARASHINA_API_KEY}}", OPENAI_API_KEY: "{{secret:OPENAI_API_KEY}}", OPENAI_MODEL: "gpt-6-luna",
};

export async function evaluationVectors(fetcher: Fetcher) {
  const vectors: number[][] = [];
  const signal = new AbortController().signal;
  const inputs = [...corpus.map(row => row.body), ...examples.map(taskEmbeddingText)];
  for (const [i, text] of inputs.entries()) {
    const vector = text && await embed(settings, text, i < corpus.length ? "RETRIEVAL_DOCUMENT" : "RETRIEVAL_QUERY", signal, fetcher);
    if (!vector) throw new Error("評価用ベクトルが不正です");
    vectors.push(vector);
  }
  return vectors;
}

function metrics(order: number[], task: number) {
  const gains = order.slice(0, 5).map(id => id === 3 * task ? 3 : id === 3 * task + 1 ? 1 : 0);
  return {
    top5: order.slice(0, 5).map(id => id + 1),
    recall: gains.filter(Boolean).length / 2,
    ndcg: gains.reduce<number>((sum, gain, i) => sum + gain / Math.log2(i + 2), 0) / (3 + 1 / Math.log2(3)),
  };
}

export async function evaluateRanking(vectors: number[][], fetcher: Fetcher) {
  const rows: { task: number; similarity: ReturnType<typeof metrics>; reranked: ReturnType<typeof metrics> }[] = [];
  for (const [index, task] of examples.entries()) {
    const query = vectors[corpus.length + index];
    if (!query) throw new Error("評価用の問いがありません");
    const candidates = corpus.map((memory, id) => {
      const document = vectors[id];
      if (!document) throw new Error("評価用の記憶がありません");
      return { memory, id, similarity: document.reduce((sum, x, j) => sum + x * (query[j] ?? 0), 0) };
    }).sort((a, b) => b.similarity - a.similarity || a.id - b.id).slice(0, 12);
    const scores = await scoreMemories(settings, task, candidates.map(item => item.memory), new AbortController().signal, fetcher);
    const ordered = candidates.map(({ id }, i) => ({ id, score: scores[i] ?? 0 })).filter(row => row.score > 0)
      .sort((a, b) => b.score - a.score);
    rows.push({
      task: index + 1, similarity: metrics(candidates.map(item => item.id), index),
      reranked: metrics((ordered.length ? ordered : candidates).map(item => item.id), index),
    });
  }
  const summary = (mode: "similarity" | "reranked") => ({
    recallAt5: rows.reduce((sum, row) => sum + row[mode].recall, 0) / rows.length,
    ndcgAt5: rows.reduce((sum, row) => sum + row[mode].ndcg, 0) / rows.length,
  });
  return { similarity: summary("similarity"), reranked: summary("reranked"), rows };
}
