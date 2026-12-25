import { compact } from "./placement-rule";

export type Intent = "yes" | "no" | "uncertain";

export function replyText(text: string) {
  return compact(text).replace(/[、,。!]/gu, "").replace(/[~〜]+$/u, "");
}

export const QUIET_QUESTION = "今日はもう電話せんほうがいい？";
const phone = /^(?:電話|通話|コール|着信)(?:を|は|も)?(?:もう)?/u;
const stop = /^(?:せんといて|せんで(?:いい|ええ)?|しないで|しなくて(?:いい|ええ)|して(?:こないで|こんで|こんといて)|やめ(?:て|といて|てほしい)?|止めて|いら(?:ん|ない)|いい(?:から)?|結構|勘弁(?:して)?|来ないで|こないで|こんといて|明日にして)$/u;
const stopRinging = /^(?:(?:かけ|掛け|鳴らさ)(?:ないで|んといて|んで)|(?:かけ|掛け)て(?:こないで|こんといて|こんで)|(?:かける|鳴らす)の(?:は|を)?やめて)$/u;
const requestEnd = /(?:って言った(?:よね|でしょ)|くれる|もらえる|ください|ほしい|欲しい|くれ|です|ね|よ|な|[?])+$/u;

export function quietIntent(text: string): Intent {
  const reply = replyText(text)
    .replace(/^(?:ごめん(?:ね)?|お願い(?:だから)?|うん|はい|悪いけど|ちょっと)+/u, "")
    .replace(/^(?:今日(?:は)?|もう|これ以上|今は)+/u, "")
    .replace(requestEnd, "");
  if (/^(?:静かにして|そっとして(?:お)?いて)$/u.test(reply)) return "yes";
  const action = reply.replace(phone, "");
  const aboutCall = action !== reply;
  if (aboutCall && stop.test(action)) return "yes";
  if (stopRinging.test(action)) return "yes";
  if (/^しつこい$/u.test(reply) || (aboutCall && /^(?:ちょっと|しつこい|多い|控えて|やめたい|いいかな)$/u.test(action))) {
    return "uncertain";
  }
  return "no";
}

const affirmative = /^(?:そうして|そうする|そうしよう|それにする|それでいこう|了承します|賛成|[分わ]かった|了解(?:です)?|りょうかい|ok|オッケー|オーケー|おけ|いいです|(?:(?:それ|その案)で)?(?:いいよ|ええよ|ええわ|お願い(?:します)?)|(?:それ|その案)でいい(?:です)?|いいよお願い(?:します)?)$/iu;
const unclear = /^(?:はいはい|大丈夫(?:です)?|いいね|それで|そうかも|そうかな|どうかな|たぶん|多分|(?:ちょっと)?迷う|(?:よく)?[分わ]からない|(?:うん|はい)?でも|(?:まあ)?いいけど|やっぱり)(?:\.{2,})?$/u;

function agrees(value: string) {
  return /^(?:はい|うん|うんうん|(?:はい|うん)大丈夫です)$/u.test(value) || affirmative.test(value.replace(/^(?:はい|うん)/u, ""));
}

export function asksAgain(text: string) {
  const value = replyText(text);
  const words = value.replace(/\?+$/u, "");
  if (/^(?:う[ー〜~ぅ]+ん|ええ|えっ?|(?:うん|はい)\.{2,}|もう一(?:度|回)(?:言って)?|なんて)$/u.test(words)) return true;
  return words !== value && (!words || agrees(words) || unclear.test(words));
}

export function agreement(text: string): Intent {
  const value = replyText(text);
  if (asksAgain(value) || unclear.test(value)) return "uncertain";
  return agrees(value) ? "yes" : "no";
}

const retract = /^(?:やっぱり?)?(?:(?:今の|それ|さっきの|この案|その案)(?:は|を)?(?:やっぱり?)?)?(?:やめ(?:る|て|ます|とく)|なし|無し|キャンセル(?:する|して)?|取り?消(?:す|し|して)|撤回(?:する|して)?|保留|変更|無理|しない|やらない)(?:で|にして|にする|ください|ね|よ)?$/u;
const reconsider = /^(?:待って|ちょっと待って|(?:やっぱり?|それは?|その案は?|さっきのは?|今のは?)(?:ちょっと|迷う|考え直したい|やめようかな|やめるかも|やめたい|違う|なしでいいかな|どうしよう))$/u;

export function cancellation(text: string, consecutive: boolean): Intent {
  const value = replyText(text);
  if (retract.test(value) || (consecutive && /^(?:いいえ|ううん|違う|ちがう)$/u.test(value))) return "yes";
  return reconsider.test(value.replace(/\?+$/u, "")) ? "uncertain" : "no";
}

export function shortReply(text: string) {
  return replyText(text).replace(/^(?:うん|はいはい|はい|よし|おっけー|ごめんね?)(?=.)/u, "")
    .replace(/(?:です|だよ|よね|ね|よ|わ|やで|やよ|けどね|ください)$/u, "");
}

const busy = /^(?:今|いま)?(?:(?:授業|講義|会議|運転|バイト|仕事|移動|食事|通話)(?:中|ちゅう)|(?:電車|バス)の中)(?:なん?だけど|だから|なので|なん?だ|で|だけど|です)?$/u;
const refusal = /^(?:(?:今日|明日|今|いま)(?:は)?|ちょっと|もう)*(?:無理(?:やって)?|むり(?:むり)?|嫌だ?|いやだ?|やだ|パス|あとにして|後にして|また(?:あと|後)で|いいや|気分じゃない|ほっといて|外にいる|手が離せない|人と話してる|忙しい|都合が悪い|難しい|休む|見送る|しない|やらない|やめ(?:て|る|とく)|いらない|いいえ|ううん|結構|話せない|できない)$/u;
const condition = /^(?:今|いま|今日(?:は)?|もう|ちょっと)*(?:しんどい|つらい|辛い|だるい|疲れた|疲れてい?る|疲れとる|眠い|ねむい|体調(?:が|は)?悪い|具合が悪い|気分が悪い|(?:頭|お腹|おなか|胃|喉|のど)が?痛い|熱が?ある|昨日寝てない|メンタルやばい|吐きそう)(?:ん?だ)?$/u;
const ready = /^(?:無理じゃない|無理ではない|忙しいけど|しんどいけど|大丈夫|できるから|でも|けど)?(?:今から|いまから|今|すぐ)?(?:やる(?:か|ところ)?|やります|始める|始めます|はじめる|とりかかる|取りかかる)$/u;
const done = /^(?:もう|さっき|とっくに|今|いま|全部|すでに)*(?:始めてい?る|始めた|やってい?る|やった|終わった|終わってい?る|終わらせた|出した|出してある|提出した|済ませた|済んだ|できた|出来た|完了(?:した)?|片[づ付]いた)$/u;

export function availability(reply: string) {
  if (busy.test(reply)) return "declined";
  if (ready.test(reply)) return "ready";
  if (condition.test(reply)) return "unwell";
  if (refusal.test(reply) || /^(?:今|いま)ちょっと$|^(?:やり|提出し|始め|終わらせ)たくない$/u.test(reply)) return "declined";
}

export function completed(reply: string): Intent | undefined {
  if (/やったこと(?:が|は)?ない|(?:やっ|終わっ|始め|提出し|出し)てい?ない|終わらない|終わったわけじゃない/u.test(reply)) return "no";
  if (/(?:たかった|かも(?:しれない)?|と思う|はず|らしい|みたい|\?)$/u.test(reply)
    && /やっ|済|終わ|出し|提出|でき|完了|片[づ付]/u.test(reply)) return "uncertain";
  if (done.test(reply)) return "yes";
}

export function vagueTime(reply: string) {
  return /^(?:(?:今日|明日|あした)の?)?(?:夜|夕方|朝|午前中|帰ってから|帰宅後|(?:ご飯|ごはん|食事|昼食|夕食|授業|仕事)の?(?:あと|後)|(?:お昼|ご飯|ごはん)(?:を)?食べたら)(?:に|から|で)?(?:やる|始める|する|にする|したい|にしたい|して)?$/u.test(reply);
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
