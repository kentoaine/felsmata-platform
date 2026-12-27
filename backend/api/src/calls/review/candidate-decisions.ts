import { asksDeadline } from "../../planning/answer-deadline";
import { datedWords } from "../call-task-speech";
import { clauses, dialogueTurns, replyVerdict } from "./dialogue";
import { mentionedWorks, type WorkName } from "./work-names";

export type Decision = "adopt" | "drop";
type Question = "own" | "ended" | "remove" | "due" | "start" | "other";

const ended = /終わっ(?:た|と[るっ]|て(?:い)?る)|終わらせた|済ん(?:だ|ど[るっ]|で(?:い)?る)|済ませ(?:た|と)|出し(?:た(?![いくら])|と[るっ]|て(?:い)?る|てある)|提出した|片[づ付]い(?:た|と)|やった(?!こと|ほう|方|ら)|なくなった|中止になった/u;
const notMine = /(?:自分|わたし|私|俺|おれ|僕|ぼく|うち)(?:の|が|に)?(?:用件|やつ|分|担当)?(?:じゃ|では?|と)?(?:ない|ちゃう|違う|関係ない)|関係(?:ない|あらへん)|(?:友達|先輩|後輩|先生|他の人|ほかの人|別の人|誰か|相手|あの人|向こう).{0,8}(?:用件|やつ|担当|やって|やる|任せ|頼ん)/u;
const unwanted = /やらない(?!と)|やらん(?!と)|せえへん|やりません|いらな?い|いらん|不要|やめ(?:る|た|とく)|外して|消して|見送/u;
const pendingWork = /まだ(?:や|だ|です|ある|残|途中|手|終わって?(?:ない|へん|ません)|やって?(?:ない|へん|ません)|できて?(?:ない|へん)|$)|残っ(?:とる|て)|途中|(?:始め|やっ)(?:とる|て(?:い)?る)|(?:やら|せ|し|出さ)(?:ないと|なきゃ|なあかん|ないかん|なならん|な$|んと)/u;
const mine = /(?:自分|わたし|私|俺|おれ|僕|ぼく|うち)の(?:用件|やつ|分|担当|や|だ|です|$)|(?:それ|これ)[はも]?やる/u;
const later = /あとで|後で|今度|また(?:今度|あと)|今は(?:いい|ええ)|わからん|わからない|覚えてない/u;
const elsewhere = /ほか[にのは]|他[にのは]|以外|次の|候補は/u;
const every = /全部|ぜんぶ|すべて|全て|どれも|どっちも|どちらも|両方|みんな|[2-9二三四五]つとも/u;

function questionOf(text: string): Question {
  const sentences = text.split(/(?<=[。!?])/u);
  const question = sentences.filter(sentence => sentence.endsWith("?")).at(-1) ?? sentences.at(-1) ?? "";
  if (asksDeadline.test(question)) return "due";
  if (/(?:外|消|除|見送|やめ)(?:し|っ|い)?(?:て|とく|とこ|といて|るで|る\?|よ)|やらんで|やらなくて|いらん|なしで/u.test(question)) return "remove";
  if (/もう.{0,4}(?:終わ|済|出し|片[づ付])/u.test(question) || (ended.test(question) && !/まだ/u.test(question))) return "ended";
  if (/残っ|抱え|まだ(?:ある|や|やる)|(?:の|が|な)?(?:用件|担当|やつ|もん)(?:で|や|か|\?)|合(?:う|っ)|間違い|自分(?:の|で|が)|やる(?:こと|つもり|予定|の)?(?:で|や|か|\?)|やらな|必要|要る|いる\?|(?:入れ|置い|し)(?:とく|とこ|て(?:いい|ええ|かまん))|タスクに/u.test(question)) return "own";
  return /どう|よか|こか/u.test(question) && /\d時|今から/u.test(question) ? "start" : "other";
}

/** 本人の言葉だけで決まる採否。「もう出した」「自分のじゃない」は見送り、「まだ残っとる」「やらなあかん」は採用。 */
function stated(text: string): Decision | undefined {
  if (pendingWork.test(text)) return "adopt";
  if (notMine.test(text) || unwanted.test(text) || (ended.test(text) && !text.endsWith("?"))) return "drop";
  if (mine.test(text)) return "adopt";
}

function answered(text: string, question: Question): Decision | undefined {
  if (/たぶん|多分|かも/u.test(text) || later.test(text)) return;
  const said = stated(text);
  if (said) return said;
  const verdict = replyVerdict(text.replace(every, "").replace(/^[、はもがを]+/u, ""), { askedAbility: true });
  if (verdict === "ask" || verdict === "unsure") return;
  if (question === "due") return datedWords(text).length || verdict === "yes" || /(?:な|無)い|なし|無し|決まって/u.test(text) ? "adopt" : undefined;
  if (verdict === "yes") return question === "other" ? undefined : question === "ended" || question === "remove" ? "drop" : "adopt";
  if (verdict === "no") return question === "own" ? "drop" : question === "ended" ? "adopt" : undefined;
}

/**
 * AI が挙げた候補を、本人が通話で引き受けたか見送ったかを読む。はっきりしない返事と話に出なかった候補は返さず、候補のまま残す。
 * 2 件以上をまとめて聞かれた「うん」は、「全部」と言ったときだけ全件への返事にする。
 */
export function candidateDecisions(lines: readonly string[], candidates: readonly WorkName[], others: readonly WorkName[] = []) {
  const decisions = new Map<string, Decision>();
  if (!candidates.length) return decisions;
  const works = [...candidates, ...others];
  const own = new Set(candidates.map(candidate => candidate.key));
  let topics: string[] = [];
  let question: Question = "other";
  let together = false;
  for (const { speaker, text } of dialogueTurns(lines)) {
    const mentioned = mentionedWorks(text, works).map(mention => mention.key);
    if (speaker === "character") {
      const sentence = text.split(/(?<=[。!?])/u).filter(part => part.endsWith("?")).at(-1) ?? "";
      const asked = mentionedWorks(sentence, works).map(mention => mention.key);
      if (asked.length || mentioned.length) topics = asked.length ? asked : mentioned;
      if (!asked.length && elsewhere.test(sentence)) topics = [];
      question = questionOf(text);
      together = every.test(text);
      continue;
    }
    const targets = mentioned.length ? mentioned : topics;
    if (targets.length === 1 || together || every.test(text)) {
      const decision = answered(text, question);
      if (decision) for (const key of targets) if (own.has(key)) decisions.set(key, decision);
    }
    if (mentioned.length) {
      for (const clause of targets.length > 1 ? clauses(text) : []) {
        const [mention, another] = mentionedWorks(clause, works);
        if (!mention || another || !own.has(mention.key)) continue;
        const rest = (clause.slice(0, mention.start) + clause.slice(mention.end)).replace(/^[はがもを]/u, "");
        const decision = stated(rest) ?? (question === "own" ? answered(rest, question) : undefined);
        if (decision) decisions.set(mention.key, decision);
      }
      topics = mentioned;
    }
    question = "other";
    together = false;
  }
  return decisions;
}
