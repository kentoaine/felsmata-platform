import { compact } from "./placement-rule";

export type Intent = "yes" | "no" | "uncertain";

export function replyText(text: string) {
  return compact(text).replace(/[、,。!.]/gu, "").replace(/[~〜]+$/u, "");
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
