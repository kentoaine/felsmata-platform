import { localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { dateWord, spokenDate } from "../../planning/one-off-plan";
import type { CallOffer } from "../call-offers";

/** 会話に出た時刻。event は「11時の予定」のように、作業の開始ではなく別の用事を指すもの。 */
export interface SpokenTime { role: "start" | "event"; index: number; end: number; date?: string; minutes: number[] }

export const eventWord = /予定|授業|講義|会議|バイト|ゼミ|打ち合わせ|打合せ|約束|イベント|用事|移動|面談/u;
const spokenClock = new RegExp(`(?:(${dateWord.source})日?の?)?(?:(午前|朝|午後|昼|夕方|夜|晩|深夜)の?)?(?<![\\d:])(\\d{1,2})(?:時(?!間)(?:(半)|(\\d{1,2})分)?|:(\\d{2}))`, "gu");
const elsewhere = /^(?:まで|頃?に?は?(?:終わ|切り上げ|寝|起き|帰|出る)|(?:が|の|は)?(?:締め?切|期限|提出|必着))/u;

/** 「一番近い締切は、案内状で今日19時やよ」の 19 時。理由や別の日時をはさんだあとの時刻は、締切の話に入れない。 */
function deadlineTime(before: string, after: string) {
  const said = /(?:締め?切り?|期限|納期|提出日)(?:は|が|って)([^。!?]*)$/u.exec(before)?.[1];
  return said !== undefined && !/^(?:から|に(?:始|はじ))/u.test(after) && !said.match(dateWord) && !/(?:けん|けど|から|ので|し|て|なら|が)、/u.test(said);
}

export function joinWeek(text: string) {
  return text.replace(/(今週|来週)の(?=[日月火水木金土]曜)/gu, "$1");
}

function minutesOf(period: string | undefined, hour: number, minute: number) {
  if (hour > 24 || minute > 59) return [];
  const morning = period === "午前" || period === "朝";
  const late = !!period && !morning && period !== "深夜";
  if (late) return [((hour < 12 ? hour + 12 : hour) % 24) * 60 + minute];
  const said = (hour % 24) * 60 + minute;
  return morning || period || hour >= 12 ? [said] : [said, said + 720];
}

/** names は作業の題名。「16時からゼミ資料」を予定と取り違えないために使う。 */
export function spokenTimes(text: string, today: string, names: readonly string[] = []): SpokenTime[] {
  return [...text.matchAll(spokenClock)].flatMap(match => {
    const [said, day, period, hour, half, minute, colon] = match;
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + said.length);
    const minutes = minutesOf(period ?? (day === "今夜" ? "夜" : undefined), Number(hour), half ? 30 : Number(minute ?? colon ?? 0));
    const follows = after.replace(/^(?:から|に|は)?の?/u, "").split(/[、。?!]/u)[0] ?? "";
    const work = names.some(name => follows.startsWith(name));
    const event = !work && (eventWord.test(follows.slice(0, 12)) || /の(?:あと|後|前|合間に)$/u.test(follows)
      || /^(?:から)?の[^、。?]{1,15}(?:のあと|の後|の前|の合間|が終わ)/u.test(after));
    if (elsewhere.test(after) || deadlineTime(before, after) || /(?:から|〜|~|-|今|いま|締め?切り?[はが]?|期限[はが]?)$/u.test(before)) return [];
    return [{ role: event ? "event" as const : "start" as const, index: match.index, end: match.index + said.length,
      ...(day ? { date: spokenDate(day, today) } : {}), minutes }];
  });
}

function offersOn(offers: readonly CallOffer[], minutes: number, date: string | undefined, zone: string) {
  return offers.filter(({ startAt }) => {
    const at = Date.parse(startAt);
    return localMinuteOfDay(at, zone) === minutes && (!date || localDate(at, zone) === date);
  });
}

/** 言った時刻と同じ開始の案を返す。「4時」は 4 時の案が無いときだけ 16 時として探す。 */
export function offersAt(time: Pick<SpokenTime, "date" | "minutes">, offers: readonly CallOffer[], zone: string) {
  for (const minutes of time.minutes) {
    const found = offersOn(offers, minutes, time.date, zone);
    if (found.length) return found;
  }
  return [];
}
