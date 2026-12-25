import { openQuestion, restates } from "./call-brain-questions";
import { quotable } from "./context-items";
import { suitableMemory } from "./life-context";
import { compact } from "./placement-rule";
import { canQuoteTask, subject } from "./question-text";

export const CHECKING = "…確かめますね... ";
export const LATER = "アプリの『今日』で確かめられるよ。";
export const GOODBYE = "うん、またね。";
export const ACKNOWLEDGE = "うん、聞いとるよ。";

export function splitSentences(text: string) {
  const complete: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/[。？！!?]+/gu)) {
    const end = match.index + match[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) complete.push(sentence);
    start = end;
  }
  return { complete, pending: text.slice(start) };
}

const numbers = /[\p{N}〇零二三四五六七八九十百千万億兆壱弐参拾廿]|一(?!番|緒|人|歩|旦|応)|半(?:分|日|時間)|数(?:分|時間|日|週間)|[月火水木金土日]曜|[（(][月火水木金土日][）)]|今日|きょう|明日|あした|あす|明後日|あさって|昨日|きのう|今[朝夜晩週月年]|来[週月年]|週末|日付|午前|午後|正午|深夜|夕方|月末|月初/u;
const kana = /(?:げつ|か|すい|もく|きん|ど|にち|[月火水木金土日])(?:ようび?|曜)|(?:れい|ぜろ|いち|(?<!何|なに|どれ|どこ)に|に(?!時間)|さん|し|よ|よん|ご|ろく|ろっ|しち|なな|はち|はっ|く|きゅう|じゅう|じゅっ|いっ)(?:じ(?:かん|はん)?|ふん|ぷん|にち|がつ|[時日月秒]|分(?!け|か))|ついたち|ふつか|みっか|よっか|いつか(?!ら)|むいか|なのか|ようか|ここのか|とおか|はつか/u;
const relativeDate = /きょう|あした|あす|あさって|しあさって|きのう|おととい|ほんじつ|らいしゅう|らいげつ|こんしゅう|こんや|ごぜん|しょうご|しゅうまつ|本日|翌日|明朝|再来|先週|隔週|平日|土日|祝日|翌週|来春|正午|時半|半時|未明/u;
const englishTime = /\b(?:sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday)?\b|\b(?:am|pm|noon|midnight|minutes?|hours?|days?|today|tomorrow|tonight|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|half|quarter)\b/iu;

function hiragana(value: string) {
  return value.replace(/[ァ-ヶ]/gu, c => String.fromCharCode(c.charCodeAt(0) - 96));
}

export function unverifiedNumber(text: string) {
  const normalized = text.normalize("NFKC");
  const value = hiragana(compact(normalized).replace(/\p{Cf}/gu, ""));
  return numbers.test(value) || kana.test(value) || relativeDate.test(value) || englishTime.test(normalized);
}

export function spokenTitle(text: string) {
  return unverifiedNumber(text) || !canQuoteTask(text) ? "作業" : subject(text);
}

export const replacements = {
  health: "体調のことは決めつけずに聞くね。",
  number: "時間や数字は、確かめてから言うね。",
  unchecked: "もう少し聞かせて。",
};
export type SpeechViolation = keyof typeof replacements;
const acknowledgements = new Set([
  "うん。", "そっか。", "なるほど。", "分かった。", "わかった。", "ありがとう。", "そうなんや。", "そうなんやね。", "聞いとるよ。",
]);
const fixedQuestions = new Set([
  "それでいい？", "いま話せる？", "ほかにある？", "ほかに気になることはある？", "もう少し話せそう？",
  "そこをもう少し聞いてもいい？", "続けてもいい？", "それ、もう少し教えて？", "もう少し小さく分けてみる？", "一人でやる？",
]);
const question = /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}々ー、,「」『』・]+(?:\?|(?:かな|の|かいね|やろか|ですか)。?)$/u;
const fault = /のせい|悪[いかくさ]/u;
const leading = /やない|じゃない|ちゃう|のでは|んでは|ほうが(?:ええ|いい)|[ただ]ら(?:ええ|いい)|[っしいん][とど]こか|[てで]おこうか|[とど]けば(?:ええ|いい)|[てで]おけば(?:ええ|いい)|[とど]く[ねよ]|てあげ|[てで]も(?:ええ|いい|大丈夫|かまわ|構わ)|代わりに|かわりに/u;
const blame = /甘え|怠け|逃げ|言い訳|だらし|さぼ|やる気|本気|いい加減|情けな|ちゃんと/u;
const reflection = /^([\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}々ー、,「」『』・]+?)(?:なん|ん|の)?やね。$/u;
const health = /貧血|ひんけつ|うつ(?:な[のん]|[やかだでのはがにっ?。、]|$)|発達障害|自律神経|低気圧|かふぇいん|くすり|びょうき|原因|治[るすせり]|必ず|改善|効[きく]|おさまる|対処|処方|回復|[せ所]いで|せいだ|治療|予防|休[んむ]|飲[んめむ]|痛[いみ]|眠|寝|食べ|疲|だる|しんど|つら|熱|咳|吐|酒|顔色|めんたる|すとれす/u;

export function checkSentence(text: string, utterances: readonly string[] = [], context: readonly string[] = [],
    results: readonly string[] = []): { text: string; code?: SpeechViolation } {
  if (acknowledgements.has(text) || fixedQuestions.has(text)) return { text };
  const line = compact(text).replace(/\p{Cf}/gu, "");
  const normalized = hiragana(line);
  if (!suitableMemory(text) || !quotable(text) || health.test(normalized)) {
    return { text: replacements.health, code: "health" };
  }
  if (unverifiedNumber(text)) return { text: replacements.number, code: "number" };
  const unchecked = { text: replacements.unchecked, code: "unchecked" } as const;
  if (line.length > 100 || blame.test(normalized)) return unchecked;
  const body = reflection.exec(line)?.[1];
  if (body) return restates(body, utterances) ? { text } : unchecked;
  if (!question.test(line) || leading.test(normalized) || fault.test(normalized)) return unchecked;
  if (!openQuestion(line, utterances, context, results)) return unchecked;
  return { text: text.replace(/[。?？]?$/u, "？") };
}
