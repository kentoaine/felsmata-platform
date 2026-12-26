import { addDays, atLocal, localDate } from "@felsmata/rhythm";
import { z } from "zod";
import { suitableMemory } from "../memory/life-context";
import type { CallItemRow } from "../models";
import { compact, spokenWindow, unclear } from "./placement-rule";

export const oneOffProposal = z.strictObject({
  sourceLine: z.number().int().describe("本人が予定名と開始日時を言った行番号。先頭は0"),
  endAt: z.string().nullable().describe("終了時刻も本人が言ったときだけオフセット付き日時。それ以外はnull"),
});
type Candidate = z.infer<typeof oneOffProposal> & { title: string; startAt: string };
export const dateWord = /今日|きょう|本日|今夜|明後日|あさって|明日|あした|あす|(?:\d{4}年)?\d{1,2}月\d{1,2}日|(?:今週|来週)?[日月火水木金土]曜/gu;
const recurring = /毎週|毎日|毎月|隔週|いつも/u;
const cancel = /取り消|撤回|なしに|今の(?:は)?なし|やめ|中止|キャンセル|行かない|行けない|なくな|やらない|しない|見送|延期|変更|断った/u;
const instant = z.iso.datetime({ offset: true });

export function mentionsDatedTime(text: string) {
  const line = compact(text);
  return !recurring.test(line) && !!line.match(dateWord) && /時(?!間)|\d:\d|午後/u.test(line);
}

export function mentionsOneOffTime(text: string) {
  if (!mentionsDatedTime(text)) return false;
  const line = compact(text);
  const weekdayOnly = line.match(dateWord)?.every(word => /^[日月火水木金土]曜$/u.test(word));
  return !weekdayOnly || !/得意|苦手|向(?:く|かない)|集中|はかど|捗|進(?:む|まない|みやすい)|しやすい|しにくい/u.test(line);
}

export function spokenDate(line: string, today: string): string | undefined {
  const dates = line.match(dateWord);
  if (dates?.length !== 1 || !dates[0]) return;
  const word = dates[0];
  if (/明後日|あさって/u.test(word)) return addDays(today, 2);
  if (/明日|あした|あす/u.test(word)) return addDays(today, 1);
  const date = /(?:(\d{4})年)?(\d+)月(\d+)日/u.exec(word);
  if (date?.[2] && date[3]) {
    const year = today.slice(0, 4);
    const md = `${date[2].padStart(2, "0")}-${date[3].padStart(2, "0")}`;
    return `${date[1] ?? String(Number(year) + (md < today.slice(5) ? 1 : 0))}-${md}`;
  }
  if (word.endsWith("曜")) {
    const mondayBasedDay = (new Date(today).getUTCDay() + 6) % 7;
    const offset = "月火水木金土日".indexOf(word.at(-2) ?? "") - mondayBasedDay;
    return addDays(today, offset + (word.startsWith("来週") || (offset < 0 && !word.startsWith("今週")) ? 7 : 0));
  }
  return today;
}

function confirmed(candidate: Candidate, lines: string[], started: number, zone: string) {
  const { sourceLine, title, startAt, endAt } = candidate;
  const line = compact(lines[sourceLine] ?? "");
  const name = compact(title);
  if (!line.startsWith("本人:") || !mentionsDatedTime(line) || !suitableMemory(line) || unclear.test(line) || cancel.test(line)
    || !name || name.length > 80 || !line.slice(3).includes(name) || name.match(dateWord) || /\d時|\d:\d|[\p{Cc}\p{Cs}]/u.test(title)
    || /未定|なら|[。！？].+|締切|締め切り|までに|以降|以前|時前|時過ぎ|未確定|できない/u.test(line)) return false;
  const later = lines.slice(sourceLine + 1).map(compact).filter((s) => s.startsWith("本人:"));
  if (later.some((s, i) => cancel.test(s) && (i === 0 || s.includes(name) || /今の|その予定/u.test(s)))) return false;
  const day = spokenDate(line, localDate(started, zone));
  if (!day || !z.iso.date().safeParse(day).success || !instant.safeParse(startAt).success) return false;
  const times = spokenWindow(line);
  const [start, end] = times;
  if (start === undefined || start < 0 || times.length > 2 || Date.parse(startAt) < started
    || atLocal(day, start, zone) !== Date.parse(startAt)) return false;
  if (end === undefined || (line.includes("午後") && !/時|\d:\d/u.test(line))) return endAt === null && !line.includes("まで");
  return endAt !== null && instant.safeParse(endAt).success && end >= 0 && end !== start
    && /(?:時(?:半|\d+分)?|:\d\d)(?:ごろ|頃|くらい|ぐらい)?(?:から|〜|~|–|-)/u.test(line)
    && atLocal(day, end + (end < start ? 1440 : 0), zone) === Date.parse(endAt);
}

export function localOneOff(callId: string, title: string, startAt: string, endAt: string | null, id: string = crypto.randomUUID()): CallItemRow {
  return { id, call_id: callId, item_group: "plan", title: title.trim(), accepted: null, detail: { startAt, oneOff: { endAt } } };
}

export function localOneOffs(callId: string, candidates: Candidate[], lines: string[], startedAt: string, zone: string,
  openTitles: string[]): CallItemRow[] {
  const existing = new Set(openTitles.map((title) => compact(title).toLowerCase()));
  const plans = new Map<string, CallItemRow>();
  for (const candidate of [...candidates].sort((a, b) => a.sourceLine - b.sourceLine)) {
    const { title, startAt, endAt } = candidate;
    const key = compact(title).toLowerCase();
    if (existing.has(key) || !confirmed(candidate, lines, Date.parse(startedAt), zone)) continue;
    plans.set(`${key}:${String(Date.parse(startAt))}`, localOneOff(callId, title, startAt, endAt));
  }
  return [...plans.values()];
}
