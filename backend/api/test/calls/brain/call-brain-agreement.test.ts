import { afterEach, assert, expect, it, vi } from "vitest";
import { explicitYes } from "../../../src/calls/brain/call-brain-history";
import { asksToPostpone } from "../../../src/calls/brain/call-brain-plan";
import { modelText, modelTool } from "./call-brain-sse";
import { character, human, liveCall } from "./call-brain-worker";

afterEach(() => { vi.restoreAllMocks(); });

async function proposal(short: boolean) {
  const { session, turn, records, brain } = await liveCall(short);
  const model = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(modelText("どこが気になる？")));
  if (!short) model.mockResolvedValueOnce(modelTool("propose", { candidateId: session.plan?.candidates[0]?.id }));
  const first = human(short ? "15分後" : "いつやればいい");
  const offer = await turn(first);
  const candidate = records()[0]?.proposal;
  assert(candidate?.effect);
  model.mockClear();
  const review = (transcript: string) => brain.review(session.userId, session.callId, [candidate.id], "キャラクター: " + offer.text + "\n本人: " + transcript);
  return { review, candidate, model, turn, records, offer, first };
}

const clear = [
  "そうしよう", "分かった", "うん、分かった", "いいです",
  "それでええわ", "いいよ〜", "おけ", "りょうかい",
  "オーケー", "うんうん", "それでいこう", "了解",
  "いいよ、お願い", "うん、それでいい", "お願いします！", "うん、その時間でお願い", "了解しました", "はい、その時刻でいいです",
  "その案でお願いしますね", "おっけー",
];
const confirm = ["はいはい", "大丈夫", "いいね", "そうかも", "うん、でもちょっと不安", "うん…でも", "その時間でいいかも", "分かったかも", "迷う"];
const repeat = ["うーん", "うん？", "はい？", "ええ", "えっ、何時って？", "えっ、もう一回？",
  "うーん、どうしようかな", "それにするってこと？", "うん、それでいいのかな？", "うーん、でもどうしよう"];

for (const short of [true, false]) {
  it.each(clear)(`言い切った「%s」を同じ案への承諾として照合する。${short ? "短い通話" : "通常の通話"}`, async line => {
    const { review, candidate, model, turn, offer, first } = await proposal(short);
    const result = await turn(first, character(offer.text), human(line));
    expect(result.tools.map(t => t.function.name)).toEqual(short ? ["note_item", "end_call"] : ["note_item"]);
    expect(await review(line)).toMatchObject([{ candidateId: candidate.id, effect: candidate.effect }]);
    expect(model).not.toHaveBeenCalled();
  });

  it.each([...confirm, ...repeat])(`「%s」は尋ね直し、肯定が届くまでは記録しない。${short ? "短い通話" : "通常の通話"}`, async line => {
    const { review, candidate, model, turn, records, offer, first } = await proposal(short);
    const lines = [first, character(offer.text), human(line)];
    const question = await turn(...lines);
    expect(question.tools).toEqual([]);
    expect(question.text).toMatch(/この時間でいい？$/u);
    if (repeat.includes(line)) {
      expect(question.text).toContain(short ? "9時15分" : "9時");
      expect(question.text).toContain("図を選ぶ");
      expect(question.text.length).toBeLessThan(offer.text.length);
    } else expect(question.text).toBe("この時間でいい？");
    expect(await review(line)).toEqual([]);
    expect(records().some(t => t.confirmed)).toBe(false);
    const yes = await turn(...lines, character(question.text), human("うん"));
    expect(yes.tools[0]?.function.name).toBe("note_item");
    const agreed = await review(line + "\nキャラクター: " + question.text + "\n本人: うん");
    expect(agreed).toMatchObject([{ candidateId: candidate.id, effect: candidate.effect }]);
    expect(agreed?.[0]?.needsConfirmation).toBeUndefined();
    expect(await review(line + "\nキャラクター: ほかにある？\n本人: うん")).toEqual([]);
    expect(model).not.toHaveBeenCalled();
  });
}

it.each(["うーん", "いいね", "ええ", "はい？"])("聞き直した後も「%s」なら同じ提案を繰り返したり、残したり、切ったりしない", async line => {
  const { review, turn, offer, first } = await proposal(true);
  const lines = [first, character(offer.text), human(line)];
  const question = await turn(...lines);
  const next = await turn(...lines, character(question.text), human(line));
  expect(next.text).not.toContain("この時間でいい？");
  expect(next.tools).toEqual([]);
  expect(await review(line + "\nキャラクター: " + question.text + "\n本人: " + line)).toEqual([]);
});

it("確認だけが聞こえたときや、別の話を挟んだときの肯定を取り込まない", async () => {
  const { turn, first, offer } = await proposal(false);
  const lines = [first, character(offer.text), human("いいね")];
  const check = await turn(...lines);
  for (const previous of [[character(check.text)], [...lines, character("別の質問？"), character(check.text)],
    [first, character(offer.text.slice(0, -5)), human("いいね"), character(check.text)]]) {
    expect((await turn(...previous, human("うん"))).tools).toEqual([]);
  }
});

it.each(["待って、もう一つある", "先生との約束はキャンセルした", "部活はやめてレポートに集中する",
  "やめてほしくない", "先生にキャンセルかなって聞いた", "やっぱり無しではない",
  "やめないで", "やっぱりやめない", "取り消したくない", "キャンセルしたわけじゃない", "さっきの話の続きをしたい"])(
  "別の用件や否定の「%s」で確認項目を消さない", async line => {
    const { review, turn, offer, first, candidate } = await proposal(false);
    await turn(first, character(offer.text), human("はい"));
    const items = await review("はい\n本人: " + line);
    expect(items).toMatchObject([{ candidateId: candidate.id }]);
    expect(items?.[0]?.needsConfirmation).toBeUndefined();
  });

it.each(["やっぱりやめる", "さっきのは無しで", "その案はキャンセルして", "取り消して", "さっきの案はキャンセルで",
  "さっきの話は無しにして"])(
  "本人が取り消したときだけ確認項目を外す %s", async line => {
    const { review, turn, offer, first } = await proposal(false);
    await turn(first, character(offer.text), human("はい"));
    expect(await review("はい\n本人: " + line)).toEqual([]);
  });

it.each(["その案はやめようかな", "さっきのはちょっと", "待って", "やっぱり迷う", "今のは取り消そうか迷ってる",
  "さっきの案は無しで？", "やっぱりキャンセルかな", "やめようかな"])(
  "取り消すか迷っている「%s」は確認が必要なままにする", async line => {
    const { review, turn, offer, first, candidate } = await proposal(false);
    await turn(first, character(offer.text), human("はい"));
    expect(await review("はい\n本人: " + line)).toMatchObject([{ candidateId: candidate.id, needsConfirmation: true }]);
  });

const notAgreed = [
  "うん、でも", "うん、でもちょっと不安", "いいけど明日は無理", "いいよ、でも明日にして",
  "うーん", "うん？", "うん…", "はいはい",
  "いいね", "まあいいけど", "いいんじゃない", "いいよって言いたいけど無理",
  "大丈夫", "結構です", "いらない", "はい？",
  "ええ", "うん、いいえ",
];
it.each(notAgreed)("条件やためらいがある「%s」を承諾にしない", line => {
  expect(explicitYes(line)).toBe(false);
});

const later = [
  "明日に回したくない", "先送りしたい", "明日に延期して",
  "明日からやる", "今日はやめる", "明日に変更になった会議がある",
  "明日で大丈夫？", "会議は明日にして", "友だちが明日に延期したいって",
  "明日までに提出する", "来週に回す", "10時に始めたい",
  "昨日の10時に始めた", "明日に回す", "明日に先生に連絡する",
  "10時に電話する", "明日に買い物する", "3時にバイトから始める",
];
it.each(later)("自分の作業の日付と移す意思の両方があるときだけ試算する %s", line => {
  const requested = ["明日に延期して", "来週に回す", "10時に始めたい", "明日に回す"];
  expect(asksToPostpone(line, [{ title: "レポート" }])).toBe(requested.includes(line));
});

it("来週への先送りは日付も時刻も決めずに尋ねる", async () => {
  const { turn, records } = await liveCall();
  const model = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected_model"));
  const answer = await turn(human("来週に回す"));
  expect(answer.text).toBe("来週の何曜日にする？");
  expect(records()[0]?.metrics.tools).toEqual([]);
  expect(model).not.toHaveBeenCalled();
});

it.each(["いいえ", "ううん", "嫌です", "嫌", "いやだ"])("提案した時刻への返事「%s」を行動自体の断りとして残さない", async line => {
  const { turn, records, first, offer, review } = await proposal(true);
  const reply = await turn(first, character(offer.text), human(line));
  expect(reply.tools.some(t => t.function.name === "note_item")).toBe(false);
  expect(records().at(-1)?.declined).toBeUndefined();
  expect(await review(line)).toEqual([]);
});

it.each(["いいけど明日は無理", "えっと", "いいよ、でも明日にして", "それでいいとは言ってない"])(
  "提案に条件や保留がついた「%s」で決めたり切ったりしない", async line => {
    const { turn, first, offer, review, model } = await proposal(true);
    const response = await turn(first, character(offer.text), human(line));
    expect(response.tools).toEqual([]);
    expect(response.text).not.toContain("またね");
    expect(await review(line)).toEqual([]);
    expect(model).not.toHaveBeenCalled();
  });

it("「うん、でも今運転中」は提案への肯定や迷いより本人の都合を優先する", async () => {
  const { turn, first, offer, review, records } = await proposal(true);
  const line = "うん、でも今運転中";
  const response = await turn(first, character(offer.text), human(line));
  expect(response.text).toBe("分かった、またあとで。");
  expect(response.tools.map(tool => tool.function.name)).toEqual(["end_call"]);
  expect(records().at(-1)?.declined).toBe(true);
  expect(await review(line)).toEqual([]);
});

it("提案のあと別の案を尋ねたら、聞き返しと取り違えない", async () => {
  const { turn, first, offer, model } = await proposal(false);
  const reply = await turn(first, character(offer.text), human("やっぱり明日なら？"));
  expect(reply.text).not.toContain("この時間でいい？");
  expect(reply.tools).toEqual([]);
  expect(model).toHaveBeenCalledOnce();
});

it("別の質問への否定で確定済みの提案を取り消さない", async () => {
  const { review, turn, offer, first, candidate } = await proposal(false);
  await turn(first, character(offer.text), human("はい"));
  expect(await review("はい\nキャラクター: ほかにもある？\n本人: いいえ")).toMatchObject([{ candidateId: candidate.id }]);
});

it("提案が途中で切れたり、別の発話を挟んだりした「うん」を記録しない", async () => {
  const { turn, first, offer, records } = await proposal(false);
  const spoken = character(offer.text);
  const yes = human("うん");
  for (const history of [
    [character(offer.text.slice(0, -5)), yes],
    [spoken, human("ちょっと待って"), character("どこが気になる？"), yes],
    [spoken, human("えっと"), yes],
    [spoken, yes, human("やっぱりやめる")],
    [yes], [character(offer.text + "ほかにある？"), yes],
  ]) {
    expect((await turn(first, ...history)).tools).toEqual([]);
    expect(records().some(record => record.confirmed)).toBe(false);
  }
});
