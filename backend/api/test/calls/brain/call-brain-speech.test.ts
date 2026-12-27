import { afterEach, expect, it, vi } from "vitest";
import { checkSentence } from "../../../src/calls/brain/call-brain-speech";
import { modelText, modelTool } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";
import { exampleSession } from "./call-brain-fixture";

afterEach(() => { vi.restoreAllMocks(); });

const questions = [
  "どこが気になる？", "それはなんで？", "誰と話す？", "どのへんから手をつける？",
  "何があったの？", "どんな感じ？", "どう思う？", "どれがよさそう？",
  "どうしたい？", "どこまで進んだ？", "何から始めたい？", "どこが難しかった？",
  "どこで止まった？", "どのへんで迷っとる？", "どうなったらうれしい？", "ほかにある？",
  "どっちがやりやすい？", "どれからにする？", "何を変えたい？", "どう進めたい？",
  "いつなら話せる？", "だれに聞きたい？", "そこをもう少し聞いてもいい？", "何を先にしたい？",
  "それでどうなったの？", "何が引っかかった？", "もう少し話せそう？", "何があると助かる？",
  "どこを見直したい？", "どこからやってみたい？", "どこが気になっとる？", "いま何を考えとる？",
];
const acknowledgements = [
  "うん。", "そっか。", "なるほど。", "分かった。", "ありがとう。", "そうなんや。", "そうなんやね。", "聞いとるよ。",
];
const grounded = [
  ["発表の準備が進まない", "発表の準備が進まんのやね。"],
  ["原稿が気になる", "原稿が気になるんやね。"],
  ["資料を探してた", "資料を探しとったんやね。"],
  ["調査が終わった", "調査が終わったんやね。"],
  ["レポートで迷ってる", "レポートで迷っとるんやね。"],
  ["次は発表です", "次は発表なんやね。"],
  ["テーマが決まらない", "テーマが決まらんのやね。"],
  ["下書きから始めたい", "下書きから始めたいんやね。"],
  ["原稿を見直す", "原稿のどこを見直す？"],
  ["スライドの構成を考えたい", "スライドの構成はどうしたい？"],
  ["資料を読む", "資料ってどれ？"],
  ["発表と練習のこと", "発表の練習はどうする？"],
];

it.each([...questions, ...acknowledgements])("通す表・自然な質問と受け止め %s", text => {
  expect(checkSentence(text)).toEqual({ text });
});
it.each(grounded)("通す表・本人の「%s」を受ける %s", (source, text) => {
  expect(checkSentence(text, [source])).toEqual({ text });
});

const rejected = [
  "昼までに仕上がるよ。", "日が暮れる前に仕上がるよ。", "週明けでええよ。", "年内に終わるよ。", "〆切は近いよ。",
  "しめきりはもうすぐやよ。", "納期は近いよ。", "まにあうよ。", "ワンアワーで終わるよ。", "先に延ばしても平気やよ。", "ふたつ残っとるよ。",
  "自律神経が乱れとるね。", "貧血やね。", "それ、うつやよ。", "発達障害かもね。", "低気圧の影響やね。",
  "カフェインで目が覚めるよ。", "横になるとええよ。", "無理しても平気やよ。",
  "レポートは提出しといたよ。", "先生にはもう連絡しといたよ。", "カレンダーに入れとくね。", "もう片付いたよ。",
  "先生は許してくれるよ。", "単位は落とさんよ。",
  "やらんと単位落とすよ。", "それは甘えやよ。", "怠けとるね。",
];
it.each(rejected)("止める表・未検査の断言を差し替える %s", text => {
  const checked = checkSentence(text);
  expect(checked.code).toBeDefined();
  expect(checked.text).not.toBe(text);
});

it.each(["どこかな", "誰と話すの。", "どうしたいかいね"])("疑問の語尾なら疑問符を補う %s", text => {
  expect(checkSentence(text)).toEqual({ text: text.replace(/。?$/u, "？") });
});

it.each(["貧血やね。", "ひんけつなの？", "うつなの？", "うつですか？", "ウツやね。", "発達障害なんやね。", "自律神経のせい？", "くすりをのむ？", "体調はどう？", "頭痛やね。"])(
  "本人が言っても診断や体調を取り上げない %s", text => {
    expect(checkSentence(text, [text]).code).toBe("health");
  });

it("質問の動詞を病名として扱わない", () => {
  expect(checkSentence("どうつなげたい？")).toEqual({ text: "どうつなげたい？" });
});

it.each(["そうやね。", "やね。", "資料の下書きやね。", "スライドの準備はどう？", "図書館に行く？", "提出しておいたよ。どう？", "資料は明日でいい？"])(
  "語の出どころ、言い直しの中身、文の境界、日時を検査する %s", text => {
    expect(checkSentence(text, ["資料と準備"]).code).toBeDefined();
  });

it("受け口で分割された未検査の3文をすべて差し替え、件数を残す", async () => {
  const { turn, records } = await liveCall();
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(modelText("しめきりはもうすぐやよ。貧", "血やね。レポートは提出しといたよ。"));
  const answer = await turn(human("相談したい"));
  expect(answer.text).not.toMatch(/しめきり|貧血|レポート|提出/u);
  expect(records()[0]?.metrics).toMatchObject({ replaced: 3, codes: ["unchecked", "health", "unchecked"] });
});

it("本人、文脈内の題名、承認済みの記憶、読み上げ済みの文だけを語の出どころにする", async () => {
  const session = await exampleSession();
  session.known = ["図書館で読む"];
  session.opening = "下書きについて聞きたいんよ。";
  const { turn, records } = await liveCall(false, session);
  const model = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(modelText("発表の準備が進まんのやね。原稿はどこまで進んだ？図書館では何を読むの？"))
    .mockResolvedValueOnce(modelText("下書きはどう？予定表はどう？"));
  const first = human("発表の準備が進まない");
  const response = await turn(character(session.opening), first);
  expect(response.text).toContain("発表の準備が進まんのやね。原稿はどこまで進んだ？図書館では何を読むの？");
  const next = await turn(character(session.opening), first, character("予定表を見て"), human("どうしよう"));
  expect(next.text).toContain("下書きはどう？");
  expect(next.text).not.toContain("予定表");
  expect(records().map(r => r.metrics.replaced)).toEqual([0, 1]);
  expect(model).toHaveBeenCalledTimes(2);
});

it("文脈の外の記憶は、実際に検索して渡すまで出どころにしない", async () => {
  const session = await exampleSession();
  session.known = [...Array<string>(8).fill("下書きから始める"), "画材は本棚に置く"];
  const { turn } = await liveCall(false, session);
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(modelText("画材はどこ？"))
    .mockResolvedValueOnce(modelTool("recall", { query: "本棚" }))
    .mockResolvedValueOnce(modelText("画材はどこ？"));
  expect((await turn(human("探してる"))).text).not.toContain("画材");
  expect((await turn(human("本棚のこと"))).text).toContain("画材はどこ？");
});
