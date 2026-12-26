import { z } from "zod";
import { suitableMemory } from "../memory/life-context";
import { compact, spokenWindow } from "../planning/placement-rule";
import { missedReason } from "./scheduling/ring-decision";
import type { MissedCall, MissedRule } from "./scheduling/ring-history";

export const missedAnswer = z.strictObject({
  reason: missedReason.describe("寝ていた、移動中、手が離せなかった、気づかなかった、その他。体調に関する理由はother"),
  preferredMinutes: z.number().int().min(0).max(1439).nullable().describe("本人がこの曜日に出やすいと言った時刻。0時からの分。言わなければnull"),
  sourceLine: z.number().int().min(0).describe("理由を本人が話した行番号。先頭は0"),
  timeLine: z.number().int().min(0).nullable().describe("出やすい時刻を本人が別の行で話したときの行番号。それ以外はnull"),
});

const evidence = {
  sleeping: /寝て|寝と|寝ちゃ|眠って|寝坊|二度寝|起き[てられ]*(?:なかっ|ず)|起きる前/u,
  commuting: /移動|通学|通勤|電車|バス|運転|向かって|道中|自転車|乗り換え/u,
  busy: /手が?離せ|手が?ふさが|忙し|忙がし|取り込ん|立て込ん|作業中|授業中|会議中|接客中|打ち合わせ中/u,
  unnoticed: /気[づ付]か|気[づ付]け|気[づ付]いてな|聞こえな|見逃し|着信に気がつか/u,
};
const noAnswer = /[わ分]から[んな]|覚えてな|秘密|理由は?ない|特にな|違う|わけ[でじ]|かもしれ|かも。?$|[?？]/u;
const declined = /(?:言い|話し|答え|教え)(?:たく(?:な|ありませ)|ませ)|言わな|話さな|答えな|パス|やめと/u;
const denied = /(?:では|じゃ|忙しく|寝て[いは]?|移動して[いは]?)(?:な|ありませ|ませ)|(?:ていたのは|たのは)(?:友人|友達|家族|同僚)|自分では/u;
const callWords = /電話|着信|通話/u;
const responseWords = /出られな|出れな|出にく|出やす|取れな|不在|気づか/u;
const unavailable = /出にく|出ら?れ(?:な|ませ|へん)|出たくな|無理|むり|難し|厳し|やめ|避け|以外|[だダ][めメ]|駄目/u;
const timeOnly = /^(?:[日月火水木金土]曜日?(?:の|は|なら)?、?)?(?:(?:深夜|午[前後]|朝|夜|翌)(?:の|は)?)?[\d時:分半]+(?:ごろ|頃|くらい|ぐらい|あたり)?(?:なら|で|に)?(?:です|だよ)?[。!]*$/u;

function userLine(lines: string[], line: number): string {
  const value = compact(lines[line] ?? "");
  return value.startsWith("本人:") ? value.slice(3) : "";
}

interface ConfirmedAnswer { rule: MissedRule; sourceLine: number }

export function confirmedMissed(question: MissedCall, answer: z.infer<typeof missedAnswer>, lines: string[]): ConfirmedAnswer | undefined {
  const { sourceLine, timeLine, preferredMinutes } = answer;
  const text = userLine(lines, sourceLine);
  if (!text || noAnswer.test(text) || declined.test(text) || denied.test(text)
    || /^(?:うん|はい|いや|そう|大丈夫|いいえ|(?:電話に?)?出ら?れなかった)[。]*$/u.test(text)) return;
  const safe = suitableMemory(text);
  const reason = safe ? answer.reason : "other";
  if (reason !== "other" && !evidence[reason].test(text)) return;
  if (reason === "other" && !responseWords.test(text) && !callWords.test(text)
    && !/^キャラクター:.*(?:電話|出られ|出れ|理由|どうして|どないし)/u.test(compact(lines[sourceLine - 1] ?? ""))) return;
  if (preferredMinutes !== null) {
    const index = timeLine ?? sourceLine;
    const when = userLine(lines, index);
    const times = spokenWindow(when, question.kind);
    const afterTime = when.slice(when.search(/\d+(?:時|:)/u));
    const day = "日月火水木金土".charAt(question.weekday - 1);
    if (Array.from(when.matchAll(/([日月火水木金土])曜/gu)).some(([, name]) => name !== day)) return;
    if (times.length !== 1 || times[0] !== preferredMinutes || noAnswer.test(when) || declined.test(when)
      || unavailable.test(afterTime) || /(?:今日|明日|今回|今週|今夜)だけ/u.test(when)) return;
    const askedWhen = index > sourceLine
      && /^キャラクター:.*(?:出やす|出ら?れ[るま]|何時なら大丈夫|(?:電話|着信).*何時)/u.test(compact(lines[index - 1] ?? ""));
    const saidWhen = /出やす|出ら?れ(?:る|ます)/u.test(afterTime)
      || ((askedWhen || index === sourceLine || callWords.test(when)) && /なら[。!]*$|がいい|にして|お願い|大丈夫|いける/u.test(afterTime));
    if (!saidWhen && !(askedWhen && timeOnly.test(when))) return;
  }
  return { sourceLine, rule: { kind: "missed", callKind: question.kind, weekday: question.weekday, at: question.at, reason, preferredMinutes } };
}

export function repeatsMissed(text: string, lines: string[], answer?: ConfirmedAnswer): boolean {
  const value = compact(text);
  if (callWords.test(value) && responseWords.test(value)) return true;
  if (!answer) return false;
  const { reason, preferredMinutes } = answer.rule;
  if (preferredMinutes !== null && callWords.test(value) && spokenWindow(value, answer.rule.callKind).includes(preferredMinutes)) return true;
  if (!callWords.test(value) && /毎週|毎朝|毎晩|[日月火水木金土]曜.*[1-9一二三四五六七八九]限/u.test(value)) return false;
  const source = userLine(lines, answer.sourceLine).replace(/[。！!]+$/u, "");
  return value.includes(source) || source.includes(value) || (reason !== "other" && evidence[reason].test(value));
}
