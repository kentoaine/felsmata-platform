import type { TaskKind } from "@felsmata/rhythm";
import { mentionsDatedTime } from "../planning/one-off-plan";
import { compact } from "../planning/placement-rule";

export type ScopeQuestion = {
  question: string;
  choices: Record<string, TaskKind>;
  goal: string;
  actions: string[];
  confirmFirst?: boolean;
};

const report: ScopeQuestion = {
  question: "どんなレポート？",
  choices: { 設問を解く: "problemset", 実験と考察: "lab_report", 文章で論じる: "report" },
  goal: "課題の条件を満たし、指定の形式で出せる状態になる",
  actions: ["課題文で必要な回答と提出方法を確認する", "回答に使う授業資料をそろえる", "指定された項目ごとに回答をまとめる", "課題文と照らして抜けを直す"],
};
const presentation: ScopeQuestion = {
  question: "ゼミで発表する内容は？",
  choices: { 論文紹介: "seminar", 進捗報告: "progress", そのほかの発表: "slides" },
  goal: "伝えたいことを資料に沿って説明できる",
  actions: ["発表の条件と伝えたい点を書き出す", "説明に使う図表を選ぶ", "話す順に見出しと図表を並べる", "資料を通して説明し、詰まった箇所を直す"],
};
const presentationCheck: ScopeQuestion = {
  ...presentation,
  confirmFirst: true,
  goal: "ゼミの発表に必要なものが揃っている",
  actions: ["ゼミの案内で発表に必要なものを確かめる"],
};
const video: ScopeQuestion = {
  question: "どんな動画を編集する？",
  choices: { YouTubeの横動画: "youtube", 縦型ショート: "reel" },
  goal: "指定された形式に合わせて動画の編集が済んでいる",
  actions: ["素材と編集指示を照らし合わせる", "使うカットを並べて尺を合わせる", "映像と音を整える", "初稿を書き出して通しで見返す"],
};

export type Selection = "automatic" | "manual" | "answer";

export function scopeAnswer(question: string, speech: string) {
  const reply = compact(speech).replace(/(?:の方)?で(?:お願い(?:します)?)?$/u, "");
  if (question === video.question) {
    if (/^(?:縦型|縦動画|縦型動画|縦型ショート|リール|ショート動画)$/u.test(reply)) return "縦型ショート";
    if (/^(?:横型|横動画|横型動画|YouTubeの横動画)$/iu.test(reply)) return "YouTubeの横動画";
  }
  if (question === presentation.question) {
    if (/^(?:研究の?)?進捗(?:の?報告)?$/u.test(reply)) return "進捗報告";
    if (/^論文の?紹介$/u.test(reply)) return "論文紹介";
    return reply;
  }
  if (question === report.question) {
    if (/^(?:演習問題|計算問題|設問)(?:を解く)?$/u.test(reply)) return "設問を解く";
    if (reply === "実験レポート") return "実験と考察";
    if (reply === "文章レポート") return "文章で論じる";
    return reply;
  }
  return speech;
}

const vertical = /リール|reels?|ショート動画|縦(?:型|長)動画|youtubeショート|shorts/iu;
const channel = /sns|インスタ|instagram|tiktok|threads|ツイッター|twitter|(?:^|[、。])x(?:に|の|で|用|へ|投稿)/iu;
const editing = /編集(?!ソフト)|(?:動画|リール)(?:を|の)?(?:制作|製作|作成|作製|作る|作り)|カット(?:済|を|だけ)|テロップ|字幕|書き出|納品|初稿|修正/u;
const posting = /投稿文|キャプション|予約投稿|投稿予約|ポスト(?:する|を書く)|(?:に|へ|を)投稿(?:する|して|しよう|したい|だけ|[。]|$)/u;

function withoutDestination(text: string) {
  return text.replace(/(?:投稿|公開|配信)(?:する|した|予定の|用の?)(?=(?:ショート|縦型|横型)?(?:動画|リール|映像|素材|原稿))/gu, "");
}

export function titleKind(title: string, goal = ""): TaskKind | null {
  const text = compact(title + "。" + goal).replace(/。$/u, "");
  if (/発表(?:の)?練習|発表リハーサル|発表の通し練習/u.test(text)) return "rehearsal";
  if (/(?:試験|テスト).*(?:対策|勉強|復習|持ち込|過去問)|(?:試験|テスト)に向け|(?:勉強|復習).*(?:試験|テスト)対策/u.test(text)) return "exam";
  if (/進捗(?:の)?報告|研究(?:の)?進み具合を報告/u.test(text)) return "progress";
  if (/論文(?:の)?紹介|紹介する論文|論文.*(?:を紹介|紹介できる|輪講資料)|輪講(?:用|の)?(?:資料|スライド)/u.test(text)) return "seminar";
  if (/レポート|課題|設問|演習問題|ワークシート|lms/iu.test(text)) {
    if (/実験(?:の)?(?:レポート|結果|データ|考察)|測定(?:値|データ).*考察/u.test(text)) return "lab_report";
    if (/演習問題|計算(?:問題|課題)|(?:設問|問題|証明)(?:を|に)(?:解|答)|\d+問(?:を解|$)/u.test(text)) return "problemset";
    if (/レポート/u.test(text)) return /文章|論じ|(?:\d|千|百)文?字/u.test(text) ? "report" : null;
    if (/授業(?:の)?課題|小課題|ワークシート|lms.*(?:回答|課題|記入)/iu.test(text)) return "coursework";
  }
  if (/動画編集ソフト|投稿(?:の)?(?:分析|効果|調査|閲覧)|(?:投稿|動画).*について(?:調べ|相談)/u.test(text)) return null;
  const short = vertical.test(text);
  const edit = editing.test(text);
  const work = withoutDestination(text);
  if (posting.test(work) || (channel.test(work) && /投稿|下書き|告知文/u.test(work) && !edit)) return "social_post";
  if (short && edit) return "reel";
  if (/youtube/iu.test(text) && edit) return "youtube";
  return null;
}

function needsChoice(title: string): ScopeQuestion | undefined {
  const text = compact(title).replace(/。$/u, "");
  if (/レポート(?:を)?(?:書く|作成|作る|仕上げる|まとめる|[0-9月日までに]+仕上げる)?$/u.test(text)) return report;
  if (/^(?:研究室の?)?ゼミの?発表試料$/u.test(text)) return presentationCheck;
  if (/^(?:研究室の?)?(?:ゼミ|輪講)の?発表(?:の?準備)?$/u.test(text)) return presentation;
  if (/(?:ゼミ|輪講)(?:の)?(?:発表)?(?:用|の)?(?:資料|スライド)(?:を)?(?:作成|作製|作る|用意|準備)?$/u.test(text)) return presentation;
  if (/^動画(?:を|の)?(?:制作|製作|作成|作製|作る|編集)$/u.test(text)) return video;
}

export function taskScope(task: { title: string; goal: string; fm_task_questions?: { question: string }[] }, selected: TaskKind | null,
  answers: { question: string; answer: string }[], selection: Selection = "automatic") {
  const branch = needsChoice(task.title);
  const answer = branch && answers.find(a => a.question === branch.question)?.answer;
  const choice = branch && answer ? scopeAnswer(branch.question, answer) : undefined;
  const chosen = branch && Object.entries(branch.choices).find(([option]) => option === choice)?.[1];
  const open = selection !== "manual" && branch && task.fm_task_questions?.some(q => q.question === branch.question);
  const preferred = selection === "answer" || open ? chosen ?? selected : selected ?? chosen;
  const kind = preferred ?? titleKind(task.title, task.goal);
  const question = !kind && !task.goal && !answers.length ? branch : undefined;
  return { kind, question, awaitingChoice: !!open && !answer,
    text: compact([task.title, task.goal, ...answers.map(a => a.answer)].join("。")) };
}

const publishing = /(?:投稿|公開)(?:する|して|し、|を?予約|を公開|を設定|完了|済|ボタンを(?:押|タップ))|予約(?:投稿|公開|する|を設定)|アップロード(?:する|して)|配信する/u;
const handingIn = /(?:提出|送信|送付|納品|入稿|アップロード|共有)(?:する|して|し、|を行|した|済)|提出済み|[をに]送る|確認を(?:依頼する|頼む)/u;

function socialPhases(text: string) {
  const draft = /(?:下書き|投稿文|キャプション|文案|原稿)(?:の?作成|を?書く)?(?:まで|だけ|のみ)|公開しない|投稿しない|(?:予約|公開|投稿)は(?:不要|しない)/u.test(text);
  const approval = !draft && /確認(?:を|の)?(?:頼|依頼|お願い|もら)|承認(?:を|が)(?:取|得|必要)|チェックを頼/u.test(text)
    && !/(?:確認依頼|承認|チェック)(?:は|が)?(?:不要|なし|しない|いらない)/u.test(text);
  const publish = publishing.test(text) || /(?:予約|公開|投稿)(?:まで|だけ|のみ)|(?:sns|インスタ|instagram|x)(?:の|に|へ)?投稿。|に投稿。/iu.test(text);
  const author = !/(?:投稿|予約|公開)(?:する)?(?:だけ|のみ)|下書き済み/u.test(text);
  return [author && "draft", !draft && "preview", approval && "review", !draft && publish && "publish"];
}

export function includesPhase(kind: TaskKind, key: string, text: string) {
  switch (kind) {
    case "social_post": return socialPhases(text).includes(key);
    case "coursework":
      if (/提出(?:する)?(?:だけ|のみ)|回答済み/u.test(text)) return key === "submit";
      return key !== "submit" || !/(?:回答|記入|下書き)(?:だけ|のみ|まで)|提出(?:は)?(?:不要|しない)/u.test(text);
    case "exam":
      return key !== "sheet" || (/持ち込(?:み(?:資料|用|可|ok)|める)/iu.test(text)
        && !/持ち込(?:み.*(?:不可|禁止|なし|不要|未定|不明|できない)|めない)/u.test(text));
    case "youtube":
    case "reel":
      if (/(?:字幕|テロップ)(?:の?修正|を直す)?(?:だけ|のみ)/u.test(text)) return key === "telop";
      if (/カット(?:編集)?(?:だけ|のみ)/u.test(text)) return key === "cut";
      if (/書き出し(?:だけ|のみ)/u.test(text)) return key === "review";
      if (/(?:修正|納品)(?:する)?(?:だけ|のみ)|初稿(?:を)?提出済/u.test(text)) return key === "revise";
      if (/カット(?:編集)?(?:済|は完了|は終わ)/u.test(text)) return key !== "brief" && key !== "cut";
      if (/初稿(?:の?提出)?まで/u.test(text)) return key !== "revise";
      return true;
    default: return true;
  }
}

export function mentionsTaskSchedule(text: string) {
  const value = compact(text).replace(/\p{Cf}/gu, "");
  return mentionsDatedTime(value)
    || /\d{1,2}月\d{1,2}日|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\/\d{1,2}(?:まで|締切|提出|納期|\([月火水木金土日]\))/u.test(value)
    || /空き(?:時間|枠)|空いてい?る(?:時間|枠)|作業枠|(?:午前|午後|夕方|夜|曜日?|時|\d{1,2}:\d{2})(?:から|まで|は|が|に)?空(?:き|いて)/u.test(value);
}

export function needsPerson(text: string) {
  const work = withoutDestination(compact(text));
  return publishing.test(work) || handingIn.test(work);
}

export function outsideScope(kind: TaskKind | null, value: string, allowed: ReadonlySet<string>) {
  const text = withoutDestination(compact(value));
  if (kind === "youtube" || kind === "reel") {
    return publishing.test(text) || (!allowed.has("revise") && /納品(?:する|して|完了|済)/u.test(text))
      || (!allowed.has("review") && !allowed.has("revise") && handingIn.test(text))
      || (!allowed.has("telop") && /(?:字幕|テロップ)を(?:入れ|付け|追加|作成|打つ)/u.test(text))
      || (!allowed.has("cut") && /カット(?:編集)?(?:を)?(?:する|して|組む)/u.test(text))
      || /撮影(?:する|して|し、)|(?:台本|サムネ(?:イル)?|企画)(?:を|の)?(?:作成|書く|作る|考える|制作)/u.test(text);
  }
  if (kind === "social_post") return (!allowed.has("publish") && publishing.test(text))
    || (!allowed.has("review") && (handingIn.test(text) || /承認を(?:依頼する|もらう)/u.test(text)));
  if (kind === "coursework") return !allowed.has("submit") && handingIn.test(text);
  return kind === "exam" && !allowed.has("sheet") && /持ち込(?:み|む)(?:用の?)?(?:資料|シート|メモ|ノート|公式集)/u.test(text);
}
