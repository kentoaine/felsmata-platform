import { compact, unclear } from "../planning/placement-rule";

const filler = /^(?:もしもし|はい|うん|ええ|どうも|ありがとう(?:ございます)?|お?願い(?:します)?|よろしく|わかった|了解|大丈夫|そう(?:する|だね)?|それで|いいよ|じゃあ?|ね|また(?:明日)?|おやすみ(?:なさい)?|バイバイ)+$/u;
const withdrawn = /(?:^|[、,。!])(?:いや|いいえ|ううん|違う|ちがう|待って|やっぱ|また今度|あとで|後で|今は無理)|今の(?:は)?なし|やめ|キャンセル|取り消|撤回|話せ(?:ない|ません|へん)|(?:もう|電話を?)切る/u;
const refusal = /^(?:ごめん[、,]?)?(?:(?:今|いま)は?話せ(?:ない|ません|へん)|今は無理|あとで|後で|やめて|もう切る|また今度|いや[、,]?やっぱり?|いいえ|ううん|保留|わからない|分からない)[ねよ.]*$/u;
const cancellationOnly = /^(?:やっぱり?|今の(?:は)?|それ(?:は)?|さっきの(?:は)?)*(?:やめる|やめます|やめとく|取り消して|取り消す|撤回|キャンセル|なし)$/u;

export function callerReply(line: string) {
  const text = compact(line);
  if (!text.startsWith("本人:")) return;
  const reply = text.slice(3).replace(/[。!]+$/u, "");
  if (!/[\p{L}\p{N}]/u.test(reply) || filler.test(reply.replace(/[、,。!.]/gu, ""))) return;
  return reply.replace(/^(?:はい|うん)[、,。]/u, "").replace(/(?:でお願いします|でお願い|です|よ)$/u, "");
}

export function settledReply<T>(lines: string[], read: (speech: string) => T | null | undefined) {
  let answer: T | undefined;
  for (const line of lines) {
    const reply = callerReply(line);
    if (!reply) continue;
    if (withdrawn.test(reply) || refusal.test(reply)) return;
    const next = unclear.test(reply) ? undefined : read(reply);
    if (next === null || (answer !== undefined && next !== answer)) return;
    answer = next;
  }
  return answer;
}

/** nods は、本人の発話が「うん」「お願い」のような短い返事だけだったこと。 */
export function callSpeech(lines: string[]) {
  if (!lines.some(line => /^(?:本人|キャラクター):/u.test(compact(line)))) return;
  const replies = lines.map(callerReply).filter((reply): reply is string => !!reply);
  const hasContent = replies.some(reply => !refusal.test(reply) && !cancellationOnly.test(reply));
  const nods = !replies.length && lines.some(line => /^本人:.*[\p{L}\p{N}]/u.test(compact(line)));
  return { replies, hasContent, nods, revised: replies.some(reply => withdrawn.test(reply)) };
}
