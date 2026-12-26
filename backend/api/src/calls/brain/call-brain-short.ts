import type { Answer } from "./call-brain-answer";
import { CONFIRM_OFFER, CONFIRM_TIME, explicitYes } from "./call-brain-history";
import { agreement, availability, completed, QUIET_QUESTION, quietIntent, replyText, requestedTime, shortReply, TIME_QUESTION, vagueTime } from "./call-brain-intent";
import type { TurnContext } from "./call-brain-session";
import { GOODBYE } from "./call-brain-speech";
import { callerReply } from "../call-speech";
import { compact } from "../../planning/placement-rule";

const farewell = /^(?:うん|はい|(?:それ)?じゃあ?|ありがとう)*(?:またね|じゃあ?ね|じゃあ?また|また(?:あと|後)でね|さようなら|おやすみ(?:なさい)?|バイバイ|ばいばい)(?:うん|じゃあ?|ありがとう)*$/u;
const endPhone = /^(?:(?:この)?(?:電話|通話)(?:を|は)?(?:もう|そろそろ)?(?:切る|切ります|切って|切りたい|終える|終えて|終わる|終わりたい|終わりにし(?:て|たい|よう)|終了して)|切って|切るね)(?:ね|よ|ください|です|くれる\??|もらえる\??)?$/u;

export function wantsToEnd(text: string) {
  const value = replyText(text);
  return farewell.test(value) || endPhone.test(value.replace(/^(?:うん|はい|じゃあ?|ありがとう|もう|そろそろ)+/u, ""));
}

export function requestsQuiet(text: string) {
  return quietIntent(text) === "yes";
}

export function quietInCall(lines: readonly string[]) {
  const question = compact("キャラクター:" + QUIET_QUESTION);
  let asked = false;
  let requested = false;
  let other = false;
  let utterance: string | undefined;
  const settle = () => {
    for (const sentence of utterance?.split(/(?<=[。!?])/u) ?? []) {
      if (requestsQuiet(sentence)) requested = true;
      else {
        const said = callerReply("本人:" + sentence);
        if (said && quietIntent(said) === "no") other = true;
      }
    }
    utterance = undefined;
  };
  for (const line of lines) {
    const value = compact(line);
    if (!value) continue;
    const named = /^(?:本人|キャラクター):/u.test(value);
    if (named) {
      settle();
      if (value.startsWith("本人:")) utterance = "";
    }
    if (utterance !== undefined) {
      const reply = named ? value.slice(3) : value;
      if (asked && explicitYes(reply)) requested = true;
      else utterance += reply;
    }
    asked = value === question;
  }
  settle();
  return { requested, only: requested && !other };
}

export function shortRemaining(call: Pick<TurnContext, "short" | "firstReplyAt">) {
  if (!call.short) return Infinity;
  const now = Date.now();
  return Math.max(0, (call.firstReplyAt ?? now) + 30_000 - now);
}

export function closeShort(answer: Answer, message = GOODBYE) {
  answer.record.stage = "close";
  answer.system("end_call", "short_call_complete", undefined, message);
}

const doneQuestion = "もう終わった？";

export async function shortTurn(answer: Answer) {
  const { call, history } = answer.input;
  if (!history.opened && !history.lines.length) {
    answer.record.stage = "open";
    answer.say(call.opening);
    return;
  }
  if (history.approved) {
    answer.note(history.approved);
    closeShort(answer);
    return;
  }
  const index = call.tasks.findIndex(t => t.id === call.plan?.focus);
  const text = shortReply(history.latest, call.tasks[index]?.title);
  const { asked } = history;
  const replyingToOffer = asked?.endsWith(CONFIRM_OFFER) || asked?.endsWith(CONFIRM_TIME);
  if (wantsToEnd(history.latest)) {
    closeShort(answer);
    return;
  }
  const denied = /^(?:いいえ|いえ|いや|ううん|まだ|違う|ちがう)$/u.test(text);
  if (replyingToOffer && (denied || /^(?:嫌だ?|いやだ)$/u.test(text))) {
    closeShort(answer, "分かった。");
    return;
  }
  if (denied && (asked === doneQuestion || asked === QUIET_QUESTION)) {
    answer.record.stage = "ask";
    answer.say("分かった。");
    return;
  }
  const state = availability(text);
  if (state === "declined") {
    answer.record.declined = true;
    closeShort(answer, "分かった、またあとで。");
    return;
  }
  if (state === "unwell") {
    closeShort(answer, "分かった。無理に今やらんでいいよ。予定はアプリで見直そう。");
    return;
  }
  const progress = completed(text);
  if (progress === "yes" || (asked === doneQuestion && explicitYes(history.latest))) {
    closeShort(answer, "分かった、ありがとう。");
    return;
  }
  if (state === "ready" || (asked !== TIME_QUESTION && explicitYes(history.latest))) {
    closeShort(answer, "分かった。");
    return;
  }
  if (!shortRemaining(call) || history.delivered.some(turn => turn.stage === "close")) {
    closeShort(answer);
    return;
  }
  answer.record.stage = "ask";
  const requested = requestedTime(text, asked === TIME_QUESTION ? history.lines.at(-3)?.content : undefined);
  if (replyingToOffer || (asked === TIME_QUESTION && !requested) || asked === doneQuestion || asked === QUIET_QUESTION) {
    answer.say("いったん決めずにおこう。");
    return;
  }
  if (asked !== TIME_QUESTION && history.delivered.some(turn => turn.stage === "ask")) {
    if (agreement(history.latest) === "uncertain") answer.say("いったん決めずにおこう。");
    else closeShort(answer);
    return;
  }
  if (!/[\p{L}\p{N}]/u.test(text)) {
    answer.say("聞こえる？");
    return;
  }
  if (call.topic === "resolved" || call.topic === "inactive") {
    if (/^(?:大丈夫|ない|ないよ|ありません|特にない|ありがとう)[。!]*$/u.test(text)) closeShort(answer);
    else answer.say("聞いとるよ。");
    return;
  }
  if (progress) {
    answer.say(progress === "uncertain" ? doneQuestion : "今から始められそう？");
    return;
  }
  if (vagueTime(text)) {
    answer.say(TIME_QUESTION);
    return;
  }
  if (index >= 0 && requested) {
    await answer.use("try_plan", { task: "t" + String(index + 1), kind: "postpone" }, requested);
    return;
  }
  return "clarify";
}
