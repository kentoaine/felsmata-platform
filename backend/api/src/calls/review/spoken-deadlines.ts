import { asksDeadline } from "../../planning/answer-deadline";
import { compact } from "../../planning/placement-rule";
import { titleKey } from "../../tasks/task-actions";
import { callerReply } from "../call-speech";
import { datedWords, taskSpeech } from "../call-task-speech";
import { clauses, dialogueTurns, replyVerdict } from "./dialogue";
import { eventWord } from "./spoken-times";
import { mentionedWorks, type WorkName } from "./work-names";

const asks = /[?]$|(?:いつ|何日|何曜日?|いつまで)(?:や|かな|やろう?|です|でしょう)*$/u;

function dueClause(clause: string, works: readonly WorkName[], asked: string | undefined) {
  const [mention, another] = mentionedWorks(clause, works);
  const name = works.find(work => work.key === (mention?.key ?? asked))?.name;
  const due = asksDeadline.test(clause) || clause.includes("まで");
  if (another || !name || (!due && !asked) || !datedWords(clause).length || /から|開始|始め/u.test(clause)
    || (!due && (eventWord.test(clause) || clause.includes("やる"))) || (due && clause.includes(compact(name)))) return clause;
  const rest = mention ? clause.slice(0, mention.start) + "、" + clause.slice(mention.end) : clause;
  return name + "の締切は" + rest.replace(/^[、はがのも]*(?:(?:締め?切り?|期限|提出日?)[はがも]?)?/u, "");
}

/**
 * 本人の発話を、どの作業の締切かが分かる形にして返す。「考察の締切はいつ？」「来週の金曜」は「考察の締切は来週の金曜」になる。
 * AI が日付を言って確かめたときは、はっきりした同意だけを本人の言葉として足す。
 */
export function deadlineReplies(lines: readonly string[], works: readonly WorkName[]) {
  const replies: string[] = [];
  let topic: string | undefined;
  let asked: { work?: string; stated?: string } | undefined;
  const heard = (text: string) => {
    const [work, another] = mentionedWorks(text, works);
    if (work) topic = another ? undefined : work.key;
    return !!work;
  };
  for (const { speaker, text, lines: said } of dialogueTurns(lines)) {
    if (speaker === "character") {
      const questions = text.split(/(?<=[。!?])/u).map(sentence => sentence.replace(/[。!]$/u, "")).filter(sentence => asks.test(sentence));
      const question = questions.at(-1) ?? "";
      if (!asksDeadline.test(question)) {
        heard(text);
        asked = undefined;
        continue;
      }
      if (!heard(question)) heard(text);
      const [stated, another] = datedWords(question);
      asked = { work: topic, ...(stated && !another ? { stated } : {}) };
      continue;
    }
    const spoken = said.flatMap(line => callerReply("本人:" + line) ?? []);
    const name = works.find(work => work.key === asked?.work)?.name;
    if (name && asked?.stated && !spoken.some(reply => datedWords(reply).length) && replyVerdict(text, { askedAbility: true }) === "yes") {
      replies.push(name + "の締切は" + asked.stated);
    }
    for (const reply of spoken) replies.push(clauses(reply).map(clause => dueClause(clause, works, asked?.work)).join("、"));
    heard(text);
    asked = undefined;
  }
  return replies;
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
