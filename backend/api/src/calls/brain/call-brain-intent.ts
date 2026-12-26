import { compact } from "../../planning/placement-rule";

export type Intent = "yes" | "no" | "uncertain";

export function replyText(text: string) {
  return compact(text).replace(/[、,。!]/gu, "").replace(/[~〜]+$/u, "");
}

export const QUIET_QUESTION = "今日はもう電話せんほうがいい？";
const quietPeriod = /^(?:今日(?:は)?|もう|これ以上|今は)+/u;
const phone = /^(?:電話|通話|コール|着信)(?:を|は|も)?/u;
const stop = /^(?:せんといて|せんで(?:いい|ええ)?|しないで|しなくて(?:いい|ええ)|して(?:こないで|こんで|こんといて)|やめ(?:て|といて|てほしい)?|止めて|いら(?:ん|ない)|(?:いい|ええ)(?:から)?|結構|勘弁(?:して)?|来ないで|こないで|こんといて|明日(?:にして|で(?:いい|ええ))|(?:なし|無し)(?:で|にして)?(?:お願い(?:します)?)?)$/u;
const stopRinging = /^(?:(?:かけ|掛け|鳴らさ)(?:ないで|んといて|んで)|(?:かけ|掛け)て(?:こないで|こんといて|こんで)|(?:かける|鳴らす)の(?:は|を)?やめて)$/u;
const requestEnd = /(?:って言った(?:よね|でしょ)|くれる|もらえる|ください|ほしい|欲しい|くれ|です|ね|よ|(?<!か)な|[?])+$/u;

export function quietIntent(text: string): Intent {
  const reply = replyText(text)
    .replace(/^(?:ごめん(?:ね)?|お願い(?:だから)?|うん|はい|悪いけど|ちょっと)+/u, "")
    .replace(quietPeriod, "")
    .replace(requestEnd, "");
  if (/^(?:静かにして|そっと(?:して(?:お)?いて|しといて))$/u.test(reply)) return "yes";
  const aboutCall = phone.test(reply);
  const action = reply.replace(phone, "").replace(quietPeriod, "");
  if (aboutCall && stop.test(action)) return "yes";
  if (stopRinging.test(action)) return "yes";
  if (/^しつこい$/u.test(reply) || (aboutCall && /^(?:ちょっと|しつこい|多い|控えて|やめたい|(?:いい|ええ)かな)(?:\.{2,})?$/u.test(action))) {
    return "uncertain";
  }
  return "no";
}

const affirmative = /^(?:そうして|そうする|そうしよう|それにする|それでいこう|了承します|賛成|[分わ]かった|了解(?:です|しました)?|りょうかい|ok|オッケー|オーケー|おっけー|おーけー|おけ|いいです|(?:(?:それ|その(?:案|時間|時刻))で)?(?:いいよ|ええよ|ええわ|お願い(?:します)?ね?)|(?:それ|その(?:案|時間|時刻))でいい(?:です)?|いいよお願い(?:します)?)$/iu;
const unclear = /^(?:はいはい|大丈夫(?:です)?|いいね|それで|そうかも|そうかな|どうかな|たぶん|多分|(?:ちょっと)?迷う|(?:よく)?[分わ]からない|やっぱり|えっと|えーと)(?:\.{2,})?$/u;
const hesitation = /^(?:(?:うん|はい|いいよ)?(?:\.{2,})?でも|(?:まあ)?いいけど)(?:(?:ちょっと|少し)?(?:不安|心配|迷う))?(?:\.{2,})?$/u;
const tentative = /(?:の?かな|かも(?:しれない)?)$/u;

function agrees(value: string) {
  return /^(?:はい|うん|うんうん|(?:はい|うん)大丈夫です)$/u.test(value) || affirmative.test(value.replace(/^(?:はい|うん)/u, ""));
}

export function asksAgain(text: string) {
  const value = replyText(text);
  const question = value.endsWith("?");
  const words = value.replace(/\?+$/u, "").replace(/^(?:えっ|えーと)(?=.)/u, "");
  if (/^(?:う[ー〜~ぅ]+ん(?:(?:でも)?どうしよう(?:かな)?)?|ええ|えっ?|(?:うん|はい)\.{2,}|もう一(?:度|回)(?:言って)?|なんて|何時(?:って|だっけ)?)$/u.test(words)) return true;
  return question && (!words || agrees(words.replace(/ってこと$/u, "").replace(tentative, "")) || unclear.test(words));
}

export function agreement(text: string): Intent {
  const value = replyText(text);
  if (asksAgain(value) || unclear.test(value) || hesitation.test(value)) return "uncertain";
  if (agrees(value)) return "yes";
  return agrees(value.replace(tentative, "")) ? "uncertain" : "no";
}

const priorOffer = /^(?:(?:今|さっき)の(?:案|話)?|それ|この案|その案)(?:は|を)?(?:やっぱり?)?/u;
const retract = /^(?:やめ(?:る|て|ます|とく)|なし|無し|キャンセル(?:する|して)?|取り?消(?:す|し|して)|撤回(?:する|して)?|保留|変更|無理|しない|やらない)(?:で|にして|にする|ください|ね|よ)?$/u;
const reconsider = /^(?:待って|ちょっと待って|迷う|考え直したい|やめようかな|やめたい|取り?消そうか迷ってい?る|なしでいいかな|どうしよう)$/u;

export function cancellation(text: string, consecutive: boolean): Intent {
  const value = replyText(text);
  const action = value.replace(/^やっぱり?/u, "").replace(priorOffer, "");
  if (retract.test(action) || (consecutive && /^(?:いいえ|ううん|違う|ちがう)$/u.test(value))) return "yes";
  const words = action.replace(/\?+$/u, "");
  if (action !== value && /^(?:ちょっと|違う)$/u.test(words)) return "uncertain";
  if (reconsider.test(words) || retract.test(words.replace(tentative, ""))) return "uncertain";
  return "no";
}

export function shortReply(text: string, title?: string) {
  const value = replyText(text).replace(/^(?:うん|はいはい|はい|よし|おっけー|ごめんね?)(?=.)/u, "")
    .replace(/(?:です|だよ|よね|ね|よ|わ|やで|やよ|けどね|ください)$/u, "")
    .replace(/とらん$/u, "てない").replace(/とる$/u, "てる").replace(/どる$/u, "でる");
  const topic = title && replyText(title);
  if (topic && value.startsWith(topic) && /^[はを]/u.test(value.slice(topic.length))) return value.slice(topic.length + 1);
  return value;
}

const situation = /^(?:(?:今日|今|いま)(?:は)?|それは|もう|ちょっと|ちょうど|少し)+/u;
const busy = /^(?:(?:授業|講義|会議|運転|バイト|仕事|移動|食事|通話)(?:中|ちゅう)|(?:電車|バス)の中|(?:車を)?運転して(?:い?る|います)|(?:授業|講義|会議|バイト|仕事)(?:が|は)?(?:もう)?(?:始|はじ)まる(?:ところ)?)(?:なん?だけど|だから|なので|なん?だ|で|だけど|です)?$/u;
const refusal = /^(?:明日は?)?(?:無理(?:やって|や)?|むり(?:むり)?|嫌だ?|いやだ?|やだ|(?:パス|見送り)(?:で)?|あとにして|後にして|また(?:あと|後)で|いいや|気分じゃない|ほっといて|外にいる|手が離せない|人と話してる|忙しい|都合が悪い|難しい|休む|休みたい|見送る|しない|やらない|やめ(?:て|る|とく)|いらない|いいえ|ううん|結構|話せない|できない)$/u;
const condition = /^(?:しんどい|つらい|辛い|だるい|疲れ(?:た|ちゃった)|疲れてい?る|眠い|ねむい|体調(?:が|は)?悪い|具合が悪い|気分が悪い|(?:頭|お腹|おなか|胃|喉|のど)が?痛い|熱が?ある|昨日寝てない|メンタルやばい|吐きそう)(?:ん?だ)?$/u;
const ready = /^(?:無理(?:じゃ|では)ないよ?|忙しいけど|しんどいけど|大丈夫|できるから|でも|けど)?(?:今から|いまから|今|すぐ|もう)?(?:やるか|やります|(?:始|はじ)めます|(?:やる|(?:始|はじ)める|(?:とり|取り)かかる)(?:ところ)?)$/u;
const done = /^(?:もう|(?:つい)?さっき|とっくに|今|いま|全部|すでに)*(?:始めてい?る|始めた|やってい?る|やった|終わった|終わってい?る|終わらせた|出した|出してある|提出した|済ませた|済んだ|できた|出来た|完了(?:した)?|片[づ付]いた)$/u;

export function availability(reply: string) {
  if (ready.test(reply)) return "ready";
  const reason = reply.replace(/^(?:いいよ)?でも/u, "").replace(situation, "");
  if (busy.test(reason) || refusal.test(reason) || /^(?:今|いま)は?ちょっと$/u.test(reply)) return "declined";
  if (/^(?:やり|提出し|始め|終わらせ)たくない$/u.test(reason)) return "declined";
  if (condition.test(reason)) return "unwell";
}

export function completed(reply: string): Intent | undefined {
  if (/やったこと(?:が|は)?ない|(?:やっ|終わっ|始め|提出し|出し)てい?ない|終わらない|終わったわけじゃない/u.test(reply)) return "no";
  if (/(?:たかった|かも(?:しれない)?|と思う|はず|らしい|みたい|\?)$/u.test(reply)
    && /やっ|済|終わ|出し|提出|でき|完了|片[づ付]/u.test(reply)) return "uncertain";
  const past = reply.replace(/わりました$/u, "わった").replace(/みました$/u, "んだ").replace(/ました$/u, "た");
  if (done.test(past)) return "yes";
}

export function vagueTime(reply: string) {
  return /^(?:(?:今日|明日|あした)の?)?(?:夜|夕方|朝|午前中|帰ってから|帰宅後|(?:ご飯|ごはん|食事|昼食|夕食|授業|仕事)の?(?:あと|後)|(?:お昼|(?:朝|昼|晩|夕)?(?:ご飯|ごはん))を?食べ(?:たら|てから))(?:に|から|で)?(?:やる|やりたい|始める|始めたい|する|にする|したい|にしたい|して)?$/u.test(reply);
}

export const TIME_QUESTION = "何時ごろにする？";
export const WEEKDAY_QUESTION = "来週の何曜日にする？";

export function requestedTime(text: string, hint = "") {
  const value = text.replace(/十五分/gu, "15分");
  if (/^(?:後で|あとで|15分)(?:やる|にする)?(?:何時がいい\??)?$/u.test(value)) return "15分後";
  if (/^(?:今日の?)?午後に(?:したい|する|して)$/u.test(value)) return "12時";
  if (/^(?:明日|明後日|後回し|先送り)(?:に(?:する|して|したい|回す))?$/u.test(value)) return value;
  if (!/^(?:明日|明後日|今日)?(?:午前|午後|夜|朝)?\d+(?:分後|時間後|時(?:半|\d+分)?|:\d\d)(?:(?:から|に|でも)?(?:やる|始める|にする|する|して|したい|いい\?))?$/u.test(value)) return;
  if (!hint || !/^\d+(?:時(?!間)|:)/u.test(value)) return value;
  const date = /明日|あした/u.test(hint) ? "明日" : "";
  const night = /夜|夕方/u.test(hint) && /^(?:0?[1-9]|1[01])(?:時|:)/u.test(value);
  return date + (night ? "夜" : "") + value;
}
