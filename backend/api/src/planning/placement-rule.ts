import { z } from "zod";
import { type memoryChange, suitableMemory } from "../memory/life-context";
import type { CallItemRow } from "../models";

export const placementProposal = z.strictObject({
  sourceLine: z.number().int().describe("根拠となる本人の発言の行番号。先頭を0とする"),
  kind: z.enum(["weekly", "before", "after"]),
  weekdays: z.array(z.number().int()).nullable().describe("日曜1〜土曜7。予定前後で曜日の指定がなければnull"),
  startMinute: z.number().int().nullable(),
  endMinute: z.number().int().nullable(),
  minutes: z.number().int().nullable().describe("予定の前後は本人が指定した10〜90分。weeklyはnull"),
});

type Proposal = z.infer<typeof placementProposal>;
type Rule = Omit<Proposal, "sourceLine">;
type LocalPlacement = CallItemRow & { detail: { placementRule: Rule } };

const weekdayNames = "日月火水木金土";
const eventWord = /予定|講義|授業|会議|打ち合わせ|ゼミ|イベント/u;
const taskWord = /作業|タスク|課題|勉強/u;
const refusal = /無理|むり|できない|出来ない|できません|できへん|置かない|入れない|入れんといて|避けて|作業不可/u;
const oneOff = /今日|きょう|本日|明日|あした|あす|明後日|今[回週月夜朝晩度]|今だけ|いま(?:だけ|は|の)|[一1][度回]|この日|その日|当日|来[週月]|次の|この前|昨日|今は|さっき|[0-9]+[月日]/u;
export const unclear = /多分|たぶん|かも|できれば|かな(?:[。、ぁあ…!]|と|$)|と思[うっ]|ならば|もし|[?？]|わけ|じゃな|ではな|とは限ら|ないことはな|なくはな|そうだ|らしい|やっぱりやめ|な(?:とき|時|場合)も|こともある|以外|除[いく]|を除き|隔週|祝日|第[1-5一二三四五]/u;

const retraction = /取り消|撤回|今のなし|今のは違う|(?:今日|明日|今回|今週)だけ|やっぱり.*(?:やめ|できる|大丈夫|がいい)/u;

export function compact(text: string) {
  return text.normalize("NFKC").replace(/\s+/gu, "");
}

export function mentionsPlacement(text: string) {
  const value = compact(text);
  return /作業を置かない|タスクを置かない/u.test(value)
    || (/予定|講義|授業|会議|ゼミ|打ち合わせ|イベント|直前|直後|午前|午後|朝|夜|時|曜|分|[0-9]:/u.test(value)
      && (refusal.test(value) || /作業を避け|タスクを避け/u.test(value)));
}

/** 「朝は重い作業ができない」のように、避ける枠を指定していない傾向は記憶の候補に残す。 */
export function mentionsPlacementRule(text: string) {
  const value = compact(text);
  if (!mentionsPlacement(value)) return false;
  return /置かない|入れない|入れんといて|避けて|作業を避け|タスクを避け|電話|通話|着信/u.test(value)
    || (eventWord.test(value) && /前|後/u.test(value.replace(/午[前後]/gu, "")))
    || (taskWord.test(value) && spokenDays(value).length > 0 && spokenWindow(value).length === 2);
}

export function spokenDays(text: string): number[] {
  if (/[日月火水木金土]曜(?:日)?(?:から|〜|~)|[月火水木金土][・、と]?[月火水木金土]|[月火水木金土][・、と]日/u.test(text)) return [-1];
  if (text.includes("平日")) return [2, 3, 4, 5, 6];
  if (/土日|週末/u.test(text)) return [1, 7];
  if (/毎日|毎朝|毎晩/u.test(text)) return [1, 2, 3, 4, 5, 6, 7];
  return [...new Set(Array.from(text.matchAll(/([日月火水木金土])曜/gu), ([, day]) => weekdayNames.indexOf(day ?? "") + 1))].sort();
}

export function spokenWindow(text: string, context?: "morning" | "evening"): number[] {
  const times = Array.from(text.matchAll(/(?:(午後|深夜|夜|午前|朝)の?)?(\d{1,2})(?:時(?!間)(?:(\d{1,2})分|(半))?|:(\d{2}))/gu),
    ([, period, hour, minute, half, clock]) => {
      let h = Number(hour);
      const m = half ? 30 : Number(minute ?? clock ?? 0);
      if (m > 59 || h > 24 || (h === 24 && m)) return -1;
      if (context === "evening" && period !== "午後") {
        if (period === "朝" || (period === "午前" && h >= 6)) return -1;
        if (h >= 6 && h < 12) h += 12;
        if (h === 12 && (period === "夜" || period === "深夜")) h = 0;
      } else if ((period === "午後" || period === "夜") && h < 12) h += 12;
      return (h % 24) * 60 + m;
    });
  if (times.length) {
    if (times.length === 2 && (times[0] ?? 0) > (times[1] ?? 0) && /午後|夜/u.test(text) && !/翌|深夜/u.test(text)) return [-1];
    return times;
  }
  if (/時|:[0-9]|昼|夕|夜|晩|明け方|早朝|未明|午前.*午後|朝.*午後/u.test(text)) return [-1];
  if (text.includes("午前")) return [0, 720];
  if (text.includes("朝")) return [240, 720];
  if (text.includes("午後")) return [720, 0];
  return [];
}

function spokenLength(anchor: string, lines: string[], sourceLine: number): number | null {
  if (/\d+(?:[.〜~]|から|か|または|ないし)\d+分|[-−]\d+分|\d+分(?:ほど|ぐらい|くらい|程度|前後)/u.test(anchor)) return null;
  const amounts = [...anchor.matchAll(/(\d+)分/gu)].filter((match) => !anchor.slice(0, match.index).endsWith("時"));
  if (amounts.length) {
    if (amounts.length !== 1 || !/(?:前|後)[のは、]?\d+分|\d+分(?:間)?(?:前|後|空け)/u.test(anchor)) return null;
    return Number(amounts[0]?.[1]);
  }
  const question = compact(lines[sourceLine + 1] ?? "");
  if (!/^キャラクター:.*何分.*(?:空け|あけ|前|後|避け|置かない)/u.test(question)) return null;
  const answer = compact(lines[sourceLine + 2] ?? "");
  return Number(/^本人:(\d+)分(?:で|間)?(?:お願い(?:します)?|です)?[。!]*$/u.exec(answer)?.[1] ?? 0);
}

function confirmedRule(proposal: Proposal, lines: string[]): Rule | null {
  const { sourceLine, kind, weekdays, startMinute, endMinute, minutes } = proposal;
  const line = compact(lines[sourceLine] ?? "");
  if (!line.startsWith("本人:") || !suitableMemory(line) || !refusal.test(line)
    || oneOff.test(line) || unclear.test(line) || /電話|通話|着信/u.test(line)) return null;
  if (lines.slice(sourceLine + 1).some((later) => /^本人[:：]/u.test(later) && retraction.test(compact(later)))) return null;

  const days = weekdays?.slice().sort() ?? [];
  if (weekdays && (!days.length || days.length > 7 || days.some((day) => day < 1 || day > 7))) return null;
  if (days.join() !== spokenDays(line).join()) return null;
  const times = spokenWindow(line);
  if (startMinute === null && endMinute === null) {
    if (times.length) return null;
  } else if (startMinute === null || endMinute === null || startMinute === endMinute
    || startMinute < 0 || endMinute < 0 || startMinute >= 1440 || endMinute >= 1440
    || times.length !== 2 || times[0] !== startMinute || times[1] !== endMinute) return null;

  if (kind === "weekly") {
    if (!days.length || !times.length || minutes !== null || !taskWord.test(line) || eventWord.test(line)) return null;
  } else {
    if (minutes === null || minutes < 10 || minutes > 90) return null;
    const anchor = line.replace(/午[前後]/gu, "");
    const direction = kind === "before" ? "前" : "後";
    if (!eventWord.test(anchor) || !anchor.includes(direction) || anchor.includes(kind === "before" ? "後" : "前")) return null;
    if (!taskWord.test(anchor) && !/(?:前|後)(?:の?\d+分間?)?(?:に?は|だと)?(?:無理|むり|できない|できません)/u.test(anchor)) return null;
    if (spokenLength(anchor, lines, sourceLine) !== minutes) return null;
  }
  return { kind, weekdays: days.length ? days : null, startMinute, endMinute, minutes };
}

export function localPlacements(callId: string, candidates: Proposal[], lines: string[]): LocalPlacement[] {
  const rules = new Map<string, Rule>();
  for (const candidate of [...candidates].sort((a, b) => a.sourceLine - b.sourceLine)) {
    const rule = confirmedRule(candidate, lines);
    if (rule) rules.set(JSON.stringify([rule.kind, rule.weekdays, rule.startMinute, rule.endMinute]), rule);
  }
  return [...rules.values()].map((placementRule) => ({
    id: crypto.randomUUID(), call_id: callId, item_group: "memory", title: "作業を置かない", detail: { placementRule }, accepted: null,
  }));
}

export function repeatsPlacement(change: z.infer<typeof memoryChange>, items: LocalPlacement[]) {
  if (!("contextKind" in change) || change.contextKind !== "time" || change.context.stance !== "avoid") return false;
  const time = change.context;
  const days = time.weekdays ?? [1, 2, 3, 4, 5, 6, 7];
  return items.some(({ detail: { placementRule: rule } }) =>
    rule.kind === "weekly" && rule.startMinute === time.startMinute && rule.endMinute === time.endMinute % 1440
    && rule.weekdays?.length === days.length && rule.weekdays.every(day => days.includes(day)));
}
