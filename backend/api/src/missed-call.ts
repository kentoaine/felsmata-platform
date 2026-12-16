import { z } from "zod";
import { suitableMemory } from "./life-context";
import { compact, spokenWindow } from "./placement-rule";
import { missedReason } from "./ring-decision";
import type { MissedCall, MissedRule } from "./ring-history";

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
const noAnswer = /[わ分]から[んな]|覚えてな|言いたくな|答えたくな|秘密|理由は?ない|特にな|違う|ではな|じゃな|わけ[でじ]|寝て[いは]?な|かもしれ|かも。?$|[?？]/u;

function userLine(lines: string[], line: number): string {
  const value = compact(lines[line] ?? "");
  return value.startsWith("本人:") ? value.slice(3) : "";
}

export function confirmedMissed(question: MissedCall, value: unknown, lines: string[]): MissedRule | undefined {
  const answer = missedAnswer.safeParse(value);
  if (!answer.success) return;
  const { sourceLine, timeLine, preferredMinutes } = answer.data;
  const text = userLine(lines, sourceLine);
  if (!text || noAnswer.test(text) || /^(?:うん|はい|いや|そう|大丈夫|いいえ|パス|(?:電話に?)?出ら?れなかった)[。]*$/u.test(text)) return;
  const safe = suitableMemory(text);
  const reason = safe ? answer.data.reason : "other";
  if (reason !== "other" && !evidence[reason].test(text)) return;
  if (reason === "other" && safe && !/出られな|出れな|取れな|電話|から|ので|中だっ|してた|していた/u.test(text)
    && !/^キャラクター:.*(?:電話|出られ|出れ|理由|どうして|どないし)/u.test(compact(lines[sourceLine - 1] ?? ""))) return;
  if (preferredMinutes !== null) {
    const index = timeLine ?? sourceLine;
    const when = userLine(lines, index);
    const times = spokenWindow(when);
    const afterTime = when.slice(when.search(/\d+(?:時|:)/u));
    const day = /([日月火水木金土])曜/u.exec(when)?.[1];
    if (day && day !== "日月火水木金土".charAt(question.weekday - 1)) return;
    if (times.length !== 1 || times[0] !== preferredMinutes || noAnswer.test(when)
      || /出にく|出ら?れな|無理|やめ|避け|以外/u.test(afterTime)) return;
    if (!/なら|出やす|出ら?れ[るま]|がいい|にして|お願い|大丈夫|いける/u.test(afterTime)
      && !/^キャラクター:.*(?:何時|いつ|出やすい)/u.test(compact(lines[index - 1] ?? ""))) return;
  }
  return { kind: "missed", callKind: question.kind, weekday: question.weekday, at: question.at, reason, preferredMinutes };
}

export function repeatsMissed(text: string, rule?: MissedRule): boolean {
  const value = compact(text);
  if (/電話|着信|通話/u.test(value) && /出られな|出れな|出にく|出やす|取れな|不在|気づか/u.test(value)) return true;
  return !!rule && rule.reason !== "other" && evidence[rule.reason].test(value);
}
