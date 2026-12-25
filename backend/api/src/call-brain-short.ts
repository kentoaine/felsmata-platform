import type { Answer } from "./call-brain-answer";
import { explicitYes } from "./call-brain-history";
import { QUIET_QUESTION, quietIntent } from "./call-brain-intent";
import type { TurnContext } from "./call-brain-session";
import { GOODBYE } from "./call-brain-speech";
import { compact } from "./placement-rule";

const farewell = /^(?:うん|はい|じゃあ?|ありがとう)*(?:またね|じゃあ?ね|さようなら|おやすみ(?:なさい)?|バイバイ|(?:もう|そろそろ)?切るね|もう切って)(?:うん|じゃあ?|ありがとう)*$/u;
const endPhone = /(?:電話|通話)を?(?:もう|そろそろ)?(?:切る|切ります|切って|切りたい|終える|終えて|終わる|終わりたい|終わりにし(?:て|たい|よう)|終了して)(?:ね|よ|ください|です)?$/u;
export function wantsToEnd(text: string) {
  const value = compact(text).replace(/[、,。!]/gu, "");
  return farewell.test(value) || endPhone.test(value);
}

export function requestsQuiet(text: string) {
  return quietIntent(text) === "yes";
}

export function quietInCall(lines: readonly string[]) {
  const question = compact("キャラクター:" + QUIET_QUESTION);
  let asked = false;
  for (const line of lines) {
    const value = compact(line);
    if (!value) continue;
    if (value.startsWith("本人:")) {
      const reply = value.slice(3);
      if (requestsQuiet(reply) || (asked && explicitYes(reply))) return true;
    }
    asked = value === question;
  }
  return false;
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

function timing(text: string) {
  if (/^(?:後で|あとで|15分)(?:やる|にする)?(?:[、,]?何時がいい\??)?[。!]*$/u.test(text)) return "15分後";
  if (/^(?:今日の?)?午後に(?:したい|する|して)[。!]*$/u.test(text)) return "12時";
  if (/明日|明後日|\d+(?:分後|時間後|時|:\d\d)|後回し|先送り/u.test(text)) return text;
}

function farewellFor(text: string) {
  if (wantsToEnd(text)) return GOODBYE;
  if (/しんどい|つらい|辛い|体調が悪い|具合が悪い/u.test(text)) return "分かった。無理せんでね。";
  if (/無理|むり|嫌だ|やりたくない|会議中|忙しい|都合が悪い|やめ[てると]|いらない|いいえ|ううん|今は難しい|今日は(?:休|見送|しない|やらない)|結構/u.test(text)) {
    return GOODBYE;
  }
  if (/始めてい?る|始めた|やってい?る|やった|終わった|出した|提出した|済ませた|完了した/u.test(text)) {
    return "分かった、ありがとう。";
  }
  if (explicitYes(text) || /^(?:(?:はい|うん)[、,]?)?(?:今から|いまから|今)?(?:やる|やります|始める|始めます)(?:ね|よ)?[。!]*$/u.test(text)) {
    return "分かった。";
  }
}

export async function shortTurn(answer: Answer) {
  const { call, history } = answer.input;
  if (!history.opened && !history.lines.length) {
    answer.record.stage = "open";
    answer.say(call.opening);
    return;
  }
  if (history.approved) answer.note(history.approved);
  else if (history.uncertain) answer.note(history.uncertain, true);
  const text = compact(history.latest).replace(/十五分/gu, "15分");
  const farewell = history.approved || history.uncertain ? GOODBYE : farewellFor(text);
  if (farewell || !shortRemaining(call) || history.delivered.some(turn => turn.stage === "ask" || turn.stage === "close")) {
    closeShort(answer, farewell);
    return;
  }
  answer.record.stage = "ask";
  if (!/[\p{L}\p{N}]/u.test(text)) {
    answer.say("聞こえる？");
    return;
  }
  if (call.topic === "resolved" || call.topic === "inactive") {
    if (/^(?:大丈夫|ない|ないよ|ありません|特にない|ありがとう)[。!]*$/u.test(text)) closeShort(answer);
    else answer.say("聞いとるよ。");
    return;
  }
  const index = call.tasks.findIndex(t => t.id === call.plan?.focus);
  const requested = timing(text);
  if (index >= 0 && requested) {
    await answer.use("try_plan", { task: "t" + String(index + 1), kind: "postpone" }, requested);
    return;
  }
  return "clarify";
}
