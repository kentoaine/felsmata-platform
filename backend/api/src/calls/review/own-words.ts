import { compact } from "../../planning/placement-rule";
import { dialogueTurns } from "./dialogue";

/** 要約の言い回しに使う語。AI だけが言っていても、背景を写したことにはならない。 */
const everyday = /今日|明日|昨日|今週|来週|今月|来月|作業|予定|時間|締め?切り?|開始|期限|確認|本人|相手|通話|電話|記録|相談|希望|必要|最初|一歩/gu;
const partOfDay = /午前|午後|今朝|今夜|朝|昼|夜/gu;
const functionWords = /^(?:の|は|が|を|に|で|と|も|へ|や|から|まで|より|について|という|として)+|(?:の|は|が|を|に|で|と|も|へ|や|から|まで|より|する|した|して|しない|ない|ている|てる|たい|です|ます|だ|こと|ところ|ほう|よう|そう|つもり)+$/gu;
const person = /(?!たくさん|皆さん)(?:[\p{Script=Han}\p{Script=Katakana}ーA-Za-z]+|\p{Script=Hiragana}{2})(?:さん|くん(?![だでやじな])|君|ちゃん(?!と)|先生|先輩)/gu;

export const letterPairs = (run: string) => run.length > 1 ? Array.from(run.slice(1), (letter, index) => run.charAt(index) + letter) : [run];

/**
 * 本人が自分で話したことかを、文ごとに確かめる。AI は背景として渡された役割・人・予定の名前も口にするので、
 * AI だけが言った語を含む文は、本人の承認を経ない要約と記憶に残さない。話し手の分からない記録と、AI の発話が無い記録はそのまま通す。
 */
export function ownWords(lines: readonly string[], titles: readonly string[]) {
  const turns = dialogueTurns(lines);
  const said = (speaker: string) => turns.filter(turn => turn.speaker === speaker).map(turn => turn.text).join("。").toLowerCase();
  const heard = said("character");
  const ground = [said("caller"), ...titles.map(title => compact(title).toLowerCase())].join("。");
  const missing = (word: string) => !ground.includes(word);

  /** AI だけが口にした語、または誰のことか本人が言っていない呼び名があるか。 */
  const borrowed = (text: string) => {
    if (!heard) return false;
    const value = compact(text).toLowerCase();
    const plain = value.replace(everyday, "、");
    const words = [
      ...(plain.match(/[\p{Script=Han}\p{Script=Katakana}ー]{2,}|[a-z]{2,}/gu) ?? []).flatMap(run => /^[a-z]/u.test(run) ? [run] : letterPairs(run)),
      ...(plain.match(/\p{Script=Hiragana}{4,}/gu) ?? []).map(run => run.replace(functionWords, "")).filter(run => run.length >= 4),
      ...(value.match(partOfDay) ?? []),
      ...(value.match(/\d+/gu) ?? []),
    ];
    return words.some(word => missing(word) && heard.includes(word)) || (value.match(person) ?? []).some(missing);
  };

  const backed = (text: string) => {
    if (!heard) return true;
    if (borrowed(text)) return false;
    const value = compact(text).toLowerCase();
    const pairsIn = (part: string) => (part.match(/[\p{Script=Han}\p{Script=Katakana}ー]+|[a-z]+|\d+/gu) ?? []).flatMap(letterPairs);
    const content = pairsIn(value.replace(everyday, "、"));
    const pairs = content.length ? content : pairsIn(value);
    return pairs.length > 0 && pairs.filter(pair => !missing(pair)).length * 2 >= pairs.length;
  };

  /** 裏の取れた文だけをつないだ要約。 */
  const summary = (text: string) => heard ? text.split(/(?<=[。！!？?\n])/u).filter(backed).join("").trim() : text;

  return { borrowed, backed, summary };
}
