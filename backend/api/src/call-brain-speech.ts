import { quotable } from "./context-items";
import { suitableMemory } from "./life-context";
import { compact } from "./placement-rule";
import { canQuoteTask, subject } from "./question-text";

export const CHECKING = "…確かめますね... ";
export const LATER = "通話のあとで、確かめた案を送るね。";
export const GOODBYE = "うん、またね。";
export const ACKNOWLEDGE = "うん、聞いとるよ。";
const NOT_CHECKED = "その見通しは、まだ確かめられてないよ。";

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

const numbers = /[\p{N}〇零一二三四五六七八九十百千万億兆壱弐参拾廿]|半(?:分|日|時間)|数(?:分|時間|日|週間)|[月火水木金土日]曜|[（(][月火水木金土日][）)]|今日|きょう|明日|あした|あす|明後日|あさって|昨日|きのう|今[朝夜晩週月年]|来[週月年]|週末|日付|午前|午後|正午|深夜|夕方|月末|月初/u;
const kana = /(?:げつ|か|すい|もく|きん|ど|にち|[月火水木金土日])(?:ようび?|曜)|(?:れい|ぜろ|いち|に|さん|し|よ|よん|ご|ろく|ろっ|しち|なな|はち|はっ|く|きゅう|じゅう|じゅっ|いっ)(?:じ(?:かん|はん)?|ふん|ぷん|にち|がつ|[時分日月秒])|ついたち|ふつか|みっか|よっか|いつか|むいか|なのか|ようか|ここのか|とおか|はつか/u;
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

export type SpeechViolation = "number" | "health" | "unchecked";
const acknowledgements = new Set([
  "うん。", "そっか。", "なるほど。", "分かった。", "わかった。", "ありがとう。", "そうなんや。", "そうなんやね。", "聞いとるよ。",
]);
const helpers = new Set(["感じ", "思う", "気", "何", "誰", "どこ", "いつ", "どう", "どれ", "する", "なる", "見直"]);
const word = /\p{Script=Han}[\p{Script=Han}々]+|\p{Script=Katakana}[\p{Script=Katakana}ー]+/gu;
const question = /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}々ー、,「」『』・]+(?:\?|(?:かな|の|かいね|やろか|ですか)。?)$/u;
const reflection = /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}々ー、,「」『』・]+やね。$/u;
const health = /貧血|ひんけつ|うつ(?:な[のん]|[やかだでのはがにっ?。、]|$)|発達障害|自律神経|低気圧|かふぇいん|くすり|びょうき|原因|治[るすせり]|必ず|改善|効[きく]|おさまる|対処|処方|回復|[せ所]いで|せいだ|治療|予防|休[んむ]|寝[れよて]|飲[んめむ]|痛[いみ]/u;

export function checkSentence(text: string, sources: readonly string[] = []): { text: string; code?: SpeechViolation } {
  if (acknowledgements.has(text)) return { text };
  if (unverifiedNumber(text)) return { text: NOT_CHECKED, code: "number" };
  const line = compact(text).replace(/\p{Cf}/gu, "");
  if (!suitableMemory(text) || !quotable(text) || health.test(hiragana(line))) {
    return { text: "体調のことは決めつけずに聞くね。", code: "health" };
  }
  const unchecked = { text: NOT_CHECKED, code: "unchecked" } as const;
  const asking = question.test(line);
  if (line.length > 100 || (!asking && !reflection.test(line))) return unchecked;
  const words = (line.match(word) ?? []).filter(w => !helpers.has(w));
  if (!asking && !words.length) return unchecked;
  if (words.some(w => !sources.some(source => compact(source).includes(w)))) return unchecked;
  return { text: asking ? text.replace(/[。?？]?$/u, "？") : text };
}
