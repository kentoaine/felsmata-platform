import { compact } from "../../planning/placement-rule";
import { agreement, asksAgain, availability, completed, shortReply } from "../brain/call-brain-intent";

/** rows は、もとの文字起こしの行番号。 */
export interface Turn { speaker: "caller" | "character"; text: string; lines: string[]; rows: number[] }

/** 音声認識が割った行をつなぎ、話し手が替わるまでを 1 回の発話にする。話し手の無い行は前の続き。 */
export function dialogueTurns(lines: readonly string[]): Turn[] {
  const turns: Turn[] = [];
  for (const [row, line] of lines.entries()) {
    const [, name, said = ""] = /^(?:(本人|キャラクター|相手):)?(.*)$/u.exec(compact(line)) ?? [];
    const last = turns.at(-1);
    const speaker = name ? (name === "本人" ? "caller" : "character") : last?.speaker;
    if (!speaker || !said) continue;
    if (last?.speaker === speaker) {
      last.text += (/[。!?、,]$/u.test(last.text) ? "" : "。") + said;
      last.lines.push(said);
      last.rows.push(row);
    } else turns.push({ speaker, text: said, lines: [said], rows: [row] });
  }
  return turns;
}

/** done は「もう始めとる」のように、案への返事ではなく済んだことの報告。ask は聞き返し。 */
export type Verdict = "yes" | "unsure" | "no" | "ask" | "done" | "other";

const hum = /^(?:まあ|う[ー〜~ぅ]+ん*|ん[ー〜~]+|う〜ん|そうやな[ぁあー]*|えー+)$/u;
const lead = /^(?:あ[ーっ]?|えー?っと|えーと|ほな|ほんなら|そしたら|じゃあ?|それじゃあ?|ごめん(?:ね)?|そう(?:やね|だね|ですね|ね)|よし)(?=.)/u;
const tail = /(?:です|ます|やで|だよ|よ|ね|で|わ|な|や)+$/u;
const refuses = /無理|むり|あかん|だめ|ダメ|駄目|嫌|^いやや?$|^い?いえ$|^ううん$|やめ|やらん|やらない|やりたくない|しない|せえへん|できない|できん|できへん|でけへん|[行い]け(?:ない|へん|ません)|違う|ちがう|ちゃう|いらん|いらない|結構|^な[しい]$|なしで|取り?消|キャンセル|撤回|あとで|後で|後に(?:して|する)|今度|見送|別の(?:時間|日)|(?:他|ほか)の(?:時間|日)|変え(?:て|たい|る)|変更|ずら|(?:遅|早)く(?:して|した|が)|厳し|きつい|難し|むずい/u;
const accepting = /(?:無理|嫌|だめ|ダメ|駄目)(?:じゃ|では?)ない|無理(?:せ|し|の)|問題ない|(?:しか|が)ない|(?:やら|し|出さ)(?:ないと|なきゃ|なあかん|ないかん|なならん)|(?:やら|せ|出さ)んと/gu;
const hedges = /けど|けれど|たぶん|多分|かも|ちょっと(?!だけ)|どうしよ|迷|悩|微妙|考え(?:る|とく|させ|たい|直)|わから(?:ん|ない|へん)|分から(?:ん|ない|へん)|でき(?:たら|れば)|(?:起き|い|行|や|間に合|時間[がは]?あ).{0,3}(?:たら|れば)|もし|なるべく|^まあ|かな[ぁあー]*$|やろか$|しんど|だる|つら|疲れ|眠い|ねむい|体調|自信ない|不安|心配|待って|保留|(?:頑張|がんば)[るっ]/u;
const limited = /^(?:とりあえず|まずは?|今から|いまから|すぐ|(?:それ|これ|最初|少し|ちょっと|[\d一二三四五六七八九十]+分)(?:だけ(?:なら|でも|は)?|(?:くらい)?なら))+(?=.)/u;
const settles = /^(?:(?:それ|これ|その(?:時間|案|感じ)|この(?:時間|案)|そ[うっち]+)(?:で|に|が|なら)?(?:いい|ええ|いく|いこ|いこう|行く|行こう?|[行い]ける|お願い(?:し)?|頼む|よろしく|やる|やろう?|する|しよう?|決まり|オッケー|ok)|(?:いい|ええ|かまん|構わん|構わない)(?:やん|と思う|んちゃう)?|(?:いつ|何時)でも(?:いい|ええ)|やる|やり|やろう?|やってみる?|やってみよう?|合(?:う|っ)(?:とる|てる|ている)|いこう?|行こう?|[行い]ける|[行い]けると思う|できる|始める|はじめる|する|そうする|そうしよう?|せや|もちろん|お願い(?:し)?|頼む|頼み|よろしく(?:お願いし)?|決まり|決定|ばっちり|了解|承知(?:し(?:た|まし))?|ok|オッケー|おっけー)$/iu;

const goesWith = /^(?:じゃあ?|ほな|ほんなら)?それで$/u;

function clauseVerdict(raw: string, askedAbility: boolean): Verdict {
  const question = raw.endsWith("?");
  const words = raw.replace(/\?+$/u, "");
  if (hum.test(words)) return "unsure";
  if (question && (asksAgain(raw) || /何|なん|いつ|どれ|どっち|\d(?:時|:)/u.test(words))) return "ask";
  if (asksAgain(raw)) return "ask";
  if (question) return "other";
  const contrary = /^(?:でも|けど|ただ|だけど)/u.test(words);
  const said = words.replace(/^(?:でも|けど|ただ|だけど)/u, "").replace(lead, "").replace(accepting, "").replace(/[〜~]+$|(?<=\p{Script=Hiragana})ー+$/u, "");
  if (!said) return contrary ? "unsure" : accepting.test(words) ? "yes" : "other";
  const bare = said.replace(/^(?:うん|はい)+(?=.)/u, "").replace(tail, "");
  if (completed(shortReply(said)) === "yes" || /^もう(?:始め|はじめ|やっ|終わ|済)|(?:始め|やっ)とる$|(?:始め|やっ)て(?:い)?る$/u.test(bare)) return "done";
  if (refuses.test(said) || availability(shortReply(said)) === "declined") return /かも|気がする|かな/u.test(said) ? "unsure" : "no";
  if (hedges.test(said)) return "unsure";
  if (/^大丈夫/u.test(bare)) return askedAbility && !contrary ? "yes" : "unsure";
  if (agreement(said) === "yes" || settles.test(bare) || settles.test(said) || settles.test(bare.replace(limited, ""))) return "yes";
  return contrary || agreement(said) === "uncertain" ? "unsure" : "other";
}

export function clauses(text: string) {
  return text.split(/(?<=\?)|[。!、,…]|\.{2,}/u).filter(Boolean);
}

/** 「うん」だけのような、中身の無い相づち。AI の話の途中に入っても返事として扱わない。 */
export function backchannel(text: string) {
  return clauses(text).every(clause => /^(?:うん|はい|ええ|へえ|ふーん|ふむ|なるほど|そう(?:なん)?|おお?)+$/u.test(clause));
}

/** 「やってみます。最初の数枚だけでもいいですか？」の問い。聞き返しや、日時を確かめる問いとは分ける。 */
function asksDetail(part: string) {
  return !asksAgain(part) && !/^(?:何|なに|なん)(?:て|の)?\?$|いつ|どっち|どれ|何時|\d(?:時|:)|今日|明日/u.test(part);
}

/** 1 回の発話の全体を読む。断りや迷いが後ろに付いた「うん」は同意にしない。 */
export function replyVerdict(text: string, { askedAbility = false }: { askedAbility?: boolean } = {}): Verdict {
  const parts = clauses(text);
  const read = parts.map(part => clauseVerdict(part, askedAbility));
  if (read.includes("done")) return "done";
  const last = (verdict: Verdict) => read.lastIndexOf(verdict);
  const accepted = read.findIndex((verdict, index) => verdict === "yes" && !backchannel(parts[index] ?? ""));
  const reversed = parts.findIndex((part, index) => index > last("no") && /^やっぱ/u.test(part)
    && clauseVerdict(part.replace(/^やっぱり?/u, ""), askedAbility) === "yes");
  if (read.includes("no")) return reversed < 0 ? "no" : replyVerdict([parts[reversed]?.replace(/^やっぱり?/u, ""), ...parts.slice(reversed + 1)].join("、"), { askedAbility });
  if (read.includes("unsure")) {
    const settled = parts.some((part, index) => read[index] === "yes" && !backchannel(part)
      && parts.every((other, at) => read[at] !== "unsure" || (hum.test(other) && at < index) || goesWith.test(other)));
    return settled ? "yes" : "unsure";
  }
  if (read.includes("ask")) {
    if (accepted >= 0 && parts.every((part, index) => read[index] !== "ask" || (index > accepted && asksDetail(part)))) return "yes";
    return read.includes("yes") ? "unsure" : "ask";
  }
  return read.includes("yes") || reversed >= 0 ? "yes" : "other";
}
