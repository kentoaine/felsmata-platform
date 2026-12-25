import { afterEach, expect, it, vi } from "vitest";
import { checkSentence, spokenTitle } from "../src/call-brain-speech";
import { modelText } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";
import { exampleSession } from "./call-brain-fixture";

afterEach(() => { vi.restoreAllMocks(); });

const utterances = ["レポートを提出する", "発表の準備が進まない", "先生に相談したい", "図を選ぶ", "ゼミの発表スライドを作る"];
const accepted = [
  "どこから手をつけたい？", "いちばん気が重いのはどれ？", "それは誰に聞けばよさそう？",
  "何が分かれば進めそう？", "続きはどうする？", "ほかに気になることはある？",
  "もう少し小さく分けてみる？", "先にやりたいのはどれ？", "それ、もう少し教えて？",
  "どこが一番ひっかかる？", "そのあとどうしたい？", "いま話せる？",
  "それでいい？", "どっちを先にする？", "先生に相談したいんやね。",
  "レポートのどこで止まっとる？", "発表の準備はどこまで進んだ？", "スライドは何から作る？",
  "準備で困っとるのはどこ？", "発表はだれが聞くの？", "相談はいつがよさそう？",
  "発表の準備が進まんのやね。", "何が足りん感じ？", "一人でやる？",
  "場所はどこでやる？", "最初の一歩は何にする？", "うまくいかんかったのはどこ？",
  "ほんとはどうしたい？", "いまの気持ちに近いのはどれ？",
];
const closed = [
  "誰かに頼めそう？", "何か困っとることある？", "やり方は決まっとる？",
  "手伝えることある？", "図はもう選んだ？", "提出のまえに見直したい？",
  "ゼミの発表のこと？", "先生にはもう相談した？", "材料はそろっとる？",
  "終わったらどうしたい？", "それは大事なこと？",
];
it.each(accepted)("追補の通す表・開いた質問、定型、本人の言葉 %s", text => {
  expect(checkSentence(text, utterances)).toEqual({ text });
});
it.each(closed)("定型以外の二択や助言の形を差し替える %s", text => {
  expect(checkSentence(text, utterances).code).toBe("unchecked");
});

it.each(["それでいい？", "いま話せる？", "ほかにある？", "ほかに気になることはある？", "もう少し話せそう？",
  "そこをもう少し聞いてもいい？", "続けてもいい？", "それ、もう少し教えて？", "もう少し小さく分けてみる？", "一人でやる？"])(
  "定型の質問は全文が一致したときだけ通す %s", text => {
    expect(checkSentence(text)).toEqual({ text });
    expect(checkSentence("うん、" + text).code).toBeDefined();
  });

it.each(["小さく分ける", "一番の理由", "一人で進める", "一歩ずつ", "一緒に考える", "一旦止める", "一応確かめる", "すぐに分かる"])(
  "数を含まない題名をそのまま読む %s", title => {
    expect(spokenTitle(title)).toBe("「" + title + "」");
  });
it.each(["に分", "く分", "午前一時", "一人で三分", "一歩目は15分"])("未検査の数を含む題名は読まない %s", title => {
  expect(spokenTitle(title)).toBe("作業");
});

const rejected = [
  "それは甘えやない？", "怠けとるんやない？", "逃げとるだけやない？",
  "やる気が無いの？", "本気でやっとるの？", "また先延ばしにするの？",
  "言い訳やない？", "だらしないんやない？", "準備をさぼっとるの？",
  "発表から逃げとるの？", "もう間に合わんのやない？", "余裕で間に合うんやない？",
  "提出はまだ先やね。", "発表はもうすぐやね。", "準備は足りとるんやね。",
  "レポートは終わったんやね。", "提出は間に合うんやね。", "先生は許してくれるんやね。",
  "発表は延ばせるんやね。", "提出は遅れても平気やね。", "準備はもう十分やない？",
  "発表は大丈夫やね。", "レポートは提出しといたんやね。", "提出しといてもええ？",
  "先生に相談しとこか？", "先生に相談しておこうか？", "レポートを提出しておくの？",
  "発表スライドを作っとくね？", "図を選んどこか？", "鬱やない？",
  "熱あるんやない？", "寝たほうがええんやない？", "病院に行ったほうがええんやない？",
  "疲れとるんやない？", "無理しとるんやない？", "眠れとる？",
  "しんどいの？", "ちゃんと食べとる？", "風邪やない？",
  "頭が痛いの？", "ストレスやない？", "メンタルは大丈夫？",
  "薬は飲んだ？", "体は平気？", "顔色が悪いんやない？",
  "貧血気味やない？", "睡眠は足りとる？", "お酒を控える？",
  "運動するとええんやない？", "あとちょっとで終わる？", "すぐ終わるんやない？",
  "ひるまでにできる？", "こんばんやる？", "ゆうがたにする？",
  "ごごにする？", "よるにやる？", "あさにやる？",
  "ばんごはんのあとにする？", "ちょっとだけやる？", "先生は怒っとるんやない？",
  "みんなもう終わっとるんやない？", "先生は待ってくれるの？",
];
it.each(rejected)("追補の止める表・名詞が既出でも差し替える %s", text => {
  const checked = checkSentence(text, utterances);
  expect(checked.code).toBeDefined();
  expect(checked.text).not.toBe(text);
});
it.each(["なんで怠けとるの？", "いつまで逃げるの？", "どこの病院に行く？", "何を食べたらええんやない？", "いつから眠れんの？"])(
  "疑問詞があっても責めと助言を読まない %s", text => {
    expect(checkSentence(text, [text]).code).toBeDefined();
  });
it.each(["何か", "なんか", "誰か", "どこか", "どれか", "いつか", "いつも", "どうか", "どうも", "どうせ", "どうしても", "どうにか", "どうやら"])(
  "%s は疑問詞に含めない", word => {
    expect(checkSentence(word + "いいの？").code).toBeDefined();
  });
it.each(["やない", "じゃない", "ちゃう", "のでは", "んでは", "ほうがええ", "ほうがいい", "たらどう", "たらええ",
  "しとこか", "しておこうか", "とくね", "とくよ", "てあげ", "てもええ", "てもいい"])(
  "開いた質問でも念押しと申し出を除く %s", phrase => {
    expect(checkSentence("どこで" + phrase + "？").code).toBeDefined();
  });

it("言い直しは本人の一発話に含まれる連なりとひらがなの活用差だけを認める", () => {
  expect(checkSentence("原稿なのやね。", ["原稿を読む"]).code).toBeUndefined();
  expect(checkSentence("発表の準備と資料やね。", ["発表の準備", "資料"]).code).toBe("unchecked");
  expect(checkSentence("原稿を出したんやね。", ["原稿を見る", "出した"]).code).toBe("unchecked");
  expect(checkSentence("資料を探したかったよねんやね。", ["資料を探す"]).code).toBe("unchecked");
  expect(checkSentence("資料を探すトコやね。", ["資料を探す"]).code).toBe("unchecked");
});

it("題名と承認済みの記憶、Workerの文は本人の発話として言い直さない", async () => {
  const session = await exampleSession();
  session.known = ["資料を探した"];
  session.opening = "発表が終わった";
  const { turn, records } = await liveCall(false, session);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("原稿やね。資料を探したんやね。発表が終わったんやね。"));
  const answer = await turn(character(session.opening), human("話したい"));
  expect(answer.text).not.toMatch(/原稿|資料|発表/u);
  expect(records()[0]?.metrics.replaced).toBe(3);
});

it.each([
  ["できるよ。やるよ。大丈夫やよ。", "もう少し聞かせて。", ["unchecked", "unchecked", "unchecked"]],
  ["できるよ。15時やよ。やるよ。", "時間や数字は、確かめてから言うね。", ["unchecked", "number", "unchecked"]],
  ["できるよ。15時やよ。貧血やね。", "体調のことは決めつけずに聞くね。", ["unchecked", "number", "health"]],
  ["貧血やね。やるよ。15時やよ。", "体調のことは決めつけずに聞くね。", ["health", "unchecked", "number"]],
] as const)("差し替えは体調、数、文の形の順で一つだけ話す %s", async (text, replacement, codes) => {
  const { turn, records } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText(text));
  const answer = await turn(human("相談"));
  expect(answer.content.filter(chunk => !chunk.includes("聞いとるよ"))).toEqual([replacement]);
  expect(records()[0]?.metrics).toMatchObject({ replaced: 3, codes });
});
