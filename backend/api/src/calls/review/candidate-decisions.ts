import { datedWords } from "../call-task-speech";
import { clauses, dialogueTurns, replyVerdict } from "./dialogue";
import { deadlineQuestion } from "./spoken-deadlines";
import { mentionedWorks, type WorkName } from "./work-names";

export type Decision = "adopt" | "drop";
/** own は本人の用件か、will はやる気や残りがあるか、fate は候補をどうするか、remove は外してよいかを聞く問い。 */
type Question = "own" | "will" | "fate" | "ended" | "remove" | "due" | "start" | "other";

const self = "(?:自分|わたし|私|俺|おれ|僕|ぼく|うち)";
const thing = "(?:用件|やつ|分|担当|仕事|もん)";
const opening = "^(?:[、はがもを]|いや|うん|あ[ーっ]?|それ|これ|もう|やっぱり?|結局";
const ended = new RegExp(opening + String.raw`|昨日|きのう|今朝|さっき|この前|先週|とっくに|全部)*(?:終わっ(?:た|と[るっ]|て(?:い)?る)|終わらせた|済ん(?:だ|ど[るっ]|で(?:い)?る)|済ませ(?:た|と)|(?:提)?出し(?:た(?!い|く)|と[るっ]|て(?:い)?る|てある)|提出した|片[づ付]い(?:た|と)|やった|なくなった|中止になった)(?!ら|こと|ほう|方|つもり|わけ|けど)`, "u");
const notMine = new RegExp([
  `${self}(?:の${thing}?(?:じゃ|では?|と|や)?|(?:じゃ|では?|と|や))(?:ない|なく|ちゃう|違う|あらへん)`,
  "担当(?:(?:じゃ|では?|と|や)?(?:ない|なく|ちゃう|違う|あらへん)|して(?:ない|へん))",
  `${opening}|${self}(?:に|と)(?:は)?)*関係(?:ない|あらへん)`,
  `(?:友達|先輩|後輩|先生|他の人|ほかの人|別の人|誰か|相手|あの人|向こう)(?:の${thing}?(?:や(?![りるっ])|だ|です|なん|[でよねわ]|$)|が(?:担当(?:や|だ|です|し(?:て|と)|する|$)|やる(?!な)|やっと[るっ]|やって(?:る|いる|と[るっ]|くれ(?:た|る|と[るっ]|て(?:い)?る)))|に任せ(?:た|と[るっ]|て(?:い)?る|てある))`,
].join("|"), "u");
const decided = /(?:やら(?:ない|ん)|やめる)こと(?:に|と)(?:した|する|なった|しと)|もう(?:やら(?:ない|ん)|いら(?:ない|ん)|やめた)(?!と)/u;
const givesUp = new RegExp(opening + String.raw`)*(?:やら(?:ない|ん|へん)|やりません|せえへん|やめ(?:る|た|ます)|いら(?:ない|ん|へん)|不要|(?:外|消)し(?:て|とい?て))(?:です|ください|んや|んだ|って|[よわでなね])*$`, "u");
/** 「今日はやらない」「下準備はいらない」のように、候補そのものではなく、いつやるかや一部の話。 */
const partial = /今日|きょう|今夜|明日|あした|今週|来週|今は|今から|午前|午後|まだ|先に|まず|準備|手伝/u;
const pendingWork = /まだ(?:や|だ|です|ある|残|途中|手|終わって?(?:ない|へん|ません)|やって?(?:ない|へん|ません)|できて?(?:ない|へん)|$)|残っ(?:とる|て)|途中|(?:始め|やっ)(?:とる|て(?:い)?る)|(?:やら|せ|し|出さ)(?:ないと|なきゃ|なあかん|ないかん|なならん|な$|んと)/u;
const mine = new RegExp(`${self}の(?:${thing}|や|だ|です|$)|(?:それ|これ)[はも]?やる`, "u");
const denies = /^(?:いや|いえ|いいえ|ううん|違(?:う|います)|ちが(?:う|います)|ちゃう|そう(?:じゃ|や)ない|それ|これ|[はもでよわねな]|です|んや|んだ)+$/u;
const affirms = /^(?:そう(?:そう)*(?:です|や|だ)?|それそれ|せや)[よねでな]*$/u;
const later = /あとで|後で|後回し|今度|また(?:今度|あと)|今は(?:いい|ええ)|保留|わからん|わからない|覚えてない/u;
const elsewhere = /ほか[にのは]|他[にのは]|以外|次の|候補は/u;
const every = /全部|ぜんぶ|すべて|全て|どれも|どっちも|どちらも|両方|みんな|[2-9二三四五]つとも/u;
const theRest = /^(?:ほか|他|それ以外|残り)(?:の(?:やつ|分|候補|もん))?は/u;

/** 候補の呼び名を、前に付いたプロジェクトの名前ごと外す。題名の中の語を、返事や問いの言葉と取り違えないため。 */
function withoutNames(text: string, works: readonly WorkName[]) {
  return mentionedWorks(text, works).sort((a, b) => b.start - a.start).reduce((rest, { start, end }) =>
    rest.slice(0, start).replace(/(?:「?[^、。!?「」はがもを]{1,20}」?の)?「?$/u, "") + rest.slice(end).replace(/^」/u, ""), text);
}

function questionOf(text: string, works: readonly WorkName[]): Question {
  const sentences = text.split(/(?<=[。!?])/u);
  const question = withoutNames(sentences.filter(sentence => sentence.endsWith("?")).at(-1) ?? sentences.at(-1) ?? "", works);
  if (deadlineQuestion(withoutNames(text, works))) return "due";
  if (new RegExp(self + `の(?:${thing}|や|で|\\?)|用件|担当|${self}(?:が|で)やる`, "u").test(question)
    || (/合(?:う|っ)|間違い/u.test(question) && /候補|用件|担当/u.test(text))) return "own";
  if (!partial.test(text)) {
    if (/(?:外|消|除)(?:(?:し|い)(?:て|と[くこい])|[すく]\?)|やら(?:ない|ん)ことに/u.test(question)) return "remove";
    if (/どうする|どうしよ/u.test(question)) return "fate";
  }
  if (new RegExp(opening + "|やつ)*もう.{0,4}(?:終わ|済|出し|片[づ付])", "u").test(question) || (ended.test(question) && !question.includes("まだ"))) return "ended";
  if (/残っ|抱え|まだ(?:ある|や|やる|必要|要る|いる)|やる(?:こと|つもり|予定|やつ|の)?(?:で|や|か|\?)|入れ(?:とく|とこ|て(?:いい|ええ|かまん))|タスクに/u.test(question)) return "will";
  return /どう|よか|こか/u.test(question) && /\d時|今から/u.test(question) ? "start" : "other";
}

/** 本人の言葉だけで決まる採否。見送りは、自分の用件でない、もう済んだ、やらないと決めた、のどれかをはっきり言ったときだけ。 */
function stated(parts: readonly string[], question: Question): Decision | undefined {
  const said = parts.filter(part => !part.endsWith("?"));
  if (said.some(part => pendingWork.test(part) && !notMine.test(part))) return "adopt";
  const asked = question === "own" || question === "fate" || question === "remove";
  if (said.some(part => notMine.test(part) || ended.test(part)
    || (!partial.test(part) && (decided.test(part) || (asked && givesUp.test(part)))))) return "drop";
  if (said.some(part => mine.test(part))) return "adopt";
}

function answered(parts: readonly string[], question: Question): Decision | undefined {
  const text = parts.join("、");
  if (/たぶん|多分|かも/u.test(text) || later.test(text)) return;
  const said = stated(parts, question);
  if (said) return said;
  const replies = parts.map(part => part.replace(every, "").replace(/^[はもがを]+/u, "")).filter(Boolean);
  const read = replies.map(part => affirms.test(part) ? "yes" : replyVerdict(part, { askedAbility: true }));
  const verdict = replyVerdict(replies.join("、"), { askedAbility: true });
  if (verdict === "ask" || verdict === "unsure") return;
  if (question === "due") return datedWords(text).length || verdict === "yes" || /(?:な|無)い|なし|無し|決まって/u.test(text) ? "adopt" : undefined;
  if (question === "own" && read.find(one => one === "yes" || one === "no") === "yes") return "adopt";
  if (verdict === "no") return question === "own" && replies.every(part => denies.test(part)) ? "drop" : question === "ended" ? "adopt" : undefined;
  if (!read.includes("yes")) return;
  return question === "will" || question === "start" ? "adopt" : question === "ended" || question === "remove" ? "drop" : undefined;
}

/**
 * AI が挙げた候補を、本人が通話で引き受けたか見送ったかを読む。はっきりしない返事と話に出なかった候補は返さず、候補のまま残す。
 * 見送りを反映すると候補が消えるので、迷ったら見送りにしない。2 件以上をまとめて聞かれた「うん」は、「全部」と言ったときだけ全件への返事にする。
 */
export function candidateDecisions(lines: readonly string[], candidates: readonly WorkName[], others: readonly WorkName[] = []) {
  const decisions = new Map<string, Decision>();
  if (!candidates.length) return decisions;
  const works = [...candidates, ...others];
  const own = new Set(candidates.map(candidate => candidate.key));
  const keysIn = (text: string) => mentionedWorks(text, works).map(mention => mention.key);
  let topics: string[] = [];
  let question: Question = "other";
  let together = false;
  for (const { speaker, text } of dialogueTurns(lines)) {
    if (speaker === "character") {
      const sentence = text.split(/(?<=[。!?])/u).filter(part => part.endsWith("?")).at(-1) ?? "";
      const asked = keysIn(sentence);
      const mentioned = asked.length ? asked : keysIn(text);
      if (mentioned.length) topics = mentioned;
      if (!asked.length && elsewhere.test(sentence)) topics = [];
      question = questionOf(text, works);
      together = every.test(text);
      continue;
    }
    // 節ごとに、どの候補の話かを分ける。名前の無い節は、直前に出た候補か、聞かれた候補の話。
    const all = together || every.test(text);
    const said = new Map<string, string[]>();
    let subjects = topics;
    for (const clause of clauses(text)) {
      const named = keysIn(clause);
      if (!named.length && theRest.test(clause)) {
        subjects = [];
        continue;
      }
      const asked = named.filter(key => topics.includes(key));
      if (named.length) subjects = asked.length ? asked : named;
      if (subjects.length > 1 && !all) continue;
      for (const key of subjects) said.set(key, [...said.get(key) ?? [], withoutNames(clause, works)]);
    }
    for (const [key, parts] of said) {
      // 聞かれていない候補を本人から挙げたときは、問いへの「いや」をその候補への返事にしない。
      const decision = own.has(key) ? answered(parts, topics.includes(key) ? question : question === "own" ? "will" : "other") : undefined;
      if (decision) decisions.set(key, decision);
    }
    if (keysIn(text).length) topics = subjects;
    question = "other";
    together = false;
  }
  return decisions;
}
