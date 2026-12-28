import { asksDeadline } from "../../planning/answer-deadline";
import { compact, unclear } from "../../planning/placement-rule";
import { titleKey } from "../../tasks/task-actions";
import { callerReply } from "../call-speech";
import { datedWords, hasMoment, taskSpeech, withoutMoments } from "../call-task-speech";
import { clauses, dialogueTurns, replyVerdict } from "./dialogue";
import { eventWord } from "./spoken-times";
import { mentionedWorks, type WorkName } from "./work-names";

const asks = /[?]$|(?:いつ|何日|何曜日?|いつまで)(?:や|かな|やろう?|です|でしょう)*$/u;
const deadline = /^(?:締め?切り?|期限|納期|提出日)(?:は|が|って|も)?/u;
const none = /^(?:特に|とくに|別に)?(?:ない|無い|なし|無し|ありません|あらへん)(?:です|だ|や)?[よねでなわ]*$/u;

const elsewhere = /から|開始|始め/u;
const asksDate = /^(?:もう|まだ|特に|とくに|それは?)*(?:いつ|何[日曜月時]|決ま|変わ|ある|[無な]い|なし)/u;
const deadlineTopic = /(?:締め?切り?|期限|納期|提出日)(?:は|が|って|も|(?:なん)?(?:や|だ)けど)?$/u;
const confirms = String.raw`(?:合(?:う|っ)(?:とる|てる|ている|てます)|いい|ええ|大丈夫|よかった|間違いない)(?:です|かな|や|よ|ね|の|な)*か?\?$`;
const confirmsDate = new RegExp("^(?:の|で|に|が|は|まで|や|だ|です|った|っけ|よ|ね|な|か)*(?:" + confirms + ")?\\??$", "u");
/** 「これで合うとる？」のように、直前に言ったことを指すだけの確認。 */
const pointing = new RegExp("^(?:(?:これ|それ|(?:この|その)(?:日|日付|締め?切り?|期限))で?)?" + confirms, "u");

/** 「明日の正午が締切なんだ」「締切は金曜」「金曜まで」のように、何の締切かを言わない節。 */
const bareDeadline = /^(?:[がはのに]?(?:締め?切り?|期限|納期|提出日)(?:は|が|って|も)?|まで)(?:なん|や|だ|です|ね|よ|ん|の|わ)*$/u;
const otherWork = /ほか|他[にの]/u;
/** 問いへの「いや、」。前に言った日時の言い直しではない。 */
const denial = /^(?:いや|いえ|いいえ|ううん)[、。](?=.)/u;

/** 締切についての問いを返す。「締切は金曜やけん、16時から考察でどう？」のように、別のことを聞いた発話は締切の問いにしない。 */
export function deadlineQuestion(text: string) {
  const sentences = text.split(/(?<=[。!?])/u).map(sentence => sentence.replace(/[。!]$/u, ""));
  const question = sentences.filter(sentence => asks.test(sentence)).at(-1);
  if (!question) return;
  const parts = clauses(question);
  const last = parts.at(-1) ?? "";
  if (pointing.test(last)) {
    const stated = parts.at(-2) ?? clauses(sentences.slice(0, sentences.lastIndexOf(question)).join("。")).at(-1) ?? "";
    const due = asksDeadline.test(stated) || (/まで(?!に)/u.test(stated) && datedWords(stated).length > 0 && !eventWord.test(stated));
    const manageable = stated.endsWith("けど") && /^大丈夫/u.test(last);
    return due && !manageable && !elsewhere.test(stated) && !stated.endsWith("?") ? stated.replace(/(?:や|だ|です|よ|ね|な|わ)*$/u, "") + "で合ってる?" : undefined;
  }
  if (/までで(?:合ってる|合うとる|いい|ええ)\?$/u.test(last)) return question;
  if (!asksDeadline.test(question) || elsewhere.test(last)) return;
  return asksDeadline.test(last) || deadlineTopic.test(parts.at(-2) ?? "") || asksDate.test(last) || (datedWords(last).length > 0 && confirmsDate.test(withoutMoments(last)))
    ? question : undefined;
}

function dueClause(clause: string, works: readonly WorkName[], asked: string | undefined, noDeadline: Set<string>, uncertain: boolean) {
  const [mention, second] = mentionedWorks(clause, works);
  const key = mention?.key ?? asked;
  const name = works.find(work => work.key === key)?.name;
  if (second || !name || !key) return clause;
  const rest = mention ? clause.slice(0, mention.start) + "、" + clause.slice(mention.end) : clause;
  const answer = rest.replace(/^[「」、はがのもに]*(?:いや|やっぱり?)?/u, "");
  if (!uncertain && (deadline.test(answer) || asked === key) && none.test(answer.replace(deadline, ""))) {
    noDeadline.add(key);
    return name + "の締切はなし";
  }
  if (uncertain || /未定|決まってな|わから|分から|取り消|撤回|違う/u.test(answer)) noDeadline.delete(key);
  const due = asksDeadline.test(clause) || clause.includes("まで");
  if ((!due && !asked) || !datedWords(clause).length || /から|開始|始め/u.test(clause)
    || (!due && (eventWord.test(clause) || /やる|時間[がは]?(?:ない|無い)/u.test(clause)))) return clause;
  noDeadline.delete(key);
  if (due && clause.includes(compact(name))) return clause;
  return name + "の締切は" + rest.replace(/^[、はがのも]*(?:(?:締め?切り?|期限|提出日?)[はがも]?)?/u, "");
}

/**
 * 本人の発話を、どの作業の締切かが分かる形にして返す。「考察の締切はいつ？」「来週の金曜」は「考察の締切は来週の金曜」になる。
 * AI が日付を言って確かめたときは、はっきりした同意だけを本人の言葉として足す。
 */
export function deadlineReplies(lines: readonly string[], works: readonly WorkName[]) {
  const replies: string[] = [];
  const noDeadline = new Set<string>();
  let topic: string | undefined;
  let asked: { work?: string; stated?: string; none: boolean } | undefined;
  let spokenOf: string | undefined;
  let mayCorrect = true;
  const heard = (text: string) => {
    const [work, another] = mentionedWorks(text, works);
    if (work) topic = another ? undefined : work.key;
    return !!work;
  };
  for (const { speaker, text, lines: said } of dialogueTurns(lines)) {
    if (speaker === "character") {
      const question = deadlineQuestion(text);
      const [only, ...rest] = mentionedWorks(text, works);
      mayCorrect = !text.includes("?") || hasMoment(text);
      spokenOf = rest.length || otherWork.test(text) ? undefined : only?.key;
      if (!question) {
        heard(text);
        asked = undefined;
        continue;
      }
      if (!heard(question)) heard(text);
      const [stated, second] = datedWords(question);
      asked = { work: topic, none: /(?:締め?切り?|期限|納期|提出日)[はが]?(?:なし|無し|ない|無い)(?:で(?:合ってる|合うとる|いい|ええ))?\?$/u.test(question),
        ...(stated && !second ? { stated } : {}) };
      continue;
    }
    const spoken = said.flatMap((line, index) =>
      callerReply("本人:" + (index || mayCorrect || hasMoment(line) ? line : line.replace(denial, ""))) ?? []);
    const name = works.find(work => work.key === asked?.work)?.name;
    if (name && asked?.work && !spoken.some(reply => datedWords(reply).length) && replyVerdict(text, { askedAbility: true }) === "yes") {
      if (asked.stated) {
        noDeadline.delete(asked.work);
        replies.push(name + "の締切は" + asked.stated);
      } else if (asked.none) noDeadline.add(asked.work);
    }
    for (const reply of spoken) {
      const uncertain = unclear.test(reply);
      const [named, second] = mentionedWorks(reply, works);
      const subject = second ? undefined : named?.key ?? asked?.work;
      replies.push(clauses(reply).map(clause => {
        const bare = bareDeadline.test(withoutMoments(clause));
        const target = deadline.test(clause) || bare || subject === asked?.work ? subject ?? (bare && !second ? spokenOf : undefined) : undefined;
        return dueClause(clause, works, target, noDeadline, uncertain);
      }).join("、"));
    }
    heard(text);
    asked = undefined;
    spokenOf = undefined;
    mayCorrect = true;
  }
  return { replies, noDeadline };
}

/** 作業を名指しして言った締切だけを返す。名前の無い「明日まで」や、同じ題名が 2 件ある作業には付けない。 */
export function spokenDeadlines(replies: readonly string[], works: readonly WorkName[], today: string, zone: string) {
  const all = taskSpeech([...replies], works.map(work => work.name), today, zone);
  const byWork = new Map<string, string[]>();
  for (const reply of replies) for (const { key } of mentionedWorks(reply, works)) byWork.set(key, [...byWork.get(key) ?? [], reply]);
  return ({ key, name }: WorkName) => {
    const own = byWork.get(key);
    if (!own?.some(reply => datedWords(reply).length) || works.filter(work => titleKey(work.name) === titleKey(name)).length > 1) return;
    return taskSpeech(own, [name], today, zone)(name)?.dueAt == null ? undefined : all(name)?.dueAt ?? undefined;
  };
}
