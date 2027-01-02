import { atLocal, localDate, localIso } from "@felsmata/rhythm";
import { z } from "zod";
import { asksDeadline, clockOn } from "../planning/answer-deadline";
import { dateWord, spokenDate } from "../planning/one-off-plan";
import { compact, unclear } from "../planning/placement-rule";

const fields = ["startAt", "dueAt"] as const;
type Field = typeof fields[number];
interface Decision {
  cancelled: boolean;
  startAt?: number | null;
  dueAt?: number | null;
  /** 同名の新規タスクが複数あるときだけ、メモごとに照合する締切。 */
  deadlines: Set<number>;
  last?: Field;
}

const clock = /(?:(?:午[前後]|朝|夜|深夜)の?)?\d{1,2}(?:時(?!間)(?:半|\d{1,2}分)?|:\d{2})/u;
const datePattern = String.raw`[今来]?月末|来月\d{1,2}日|` + dateWord.source + String.raw`|(?<!\d)\d{1,2}日(?!間|前|後)`;
const moment = new RegExp("(" + datePattern + ")(?:(?<=曜)日)?(?:の?(" + clock.source + "))?|(" + clock.source + ")", "gu");
const correction = /^(?:いや|違う|ちがう|やっぱり?|やはり|訂正|(?:じゃ|では)なく(?:て)?)+/u;
const cancel = /やめ(?:る|た|て|とく|ます|よう)|中止|キャンセル|取り消|取消|撤回|今の(?:は)?なし|なしに(?:する|して)/u;
const unavailable = /無理|むり|難し|できな|やらな|しない|なし|未定|未確定|決めな|決まってな|見送|保留|外して/u;
const startWord = /開始|着手|始める(?:時刻|時間)/u;
const event = /会議|講義|授業|打ち合わせ|打合せ|予定|約束|イベント|バイト|ゼミ/u;
const endOfDay = 23 * 60 + 59;

function dateFor(word: string, today: string) {
  const next = word.startsWith("来月");
  const day = /^(?:来月)?(\d{1,2})日$/u.exec(word)?.[1];
  const last = /^[今来]?月末$/u.test(word);
  if (!day && !last) return spokenDate(word, today);
  const month = new Date(today);
  if (next || (day && Number(day) < month.getUTCDate())) month.setUTCMonth(month.getUTCMonth() + 1, 1);
  if (last) return new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  return month.toISOString().slice(0, 8) + String(day).padStart(2, "0");
}

/** 「夕方の5時」「正午」「今夜8時」を、時刻として読める言い方にそろえる。 */
function clockWords(text: string) {
  const clocked = String.raw`の?(\d{1,2})(?=時(?!間)|:\d{2})`;
  return text.replace(/正午/gu, "12時")
    .replace(new RegExp("今[夜晩]" + clocked, "gu"), "今日夜$1")
    .replace(new RegExp("晩" + clocked, "gu"), "夜$1")
    .replace(new RegExp("(?:夕方?|お?昼)" + clocked, "gu"), (_, hour: string) => (Number(hour) < 10 ? "午後" : "") + hour);
}

function plain(text: string) {
  return clockWords(compact(text)).replace(/(今週|来週|来月)の/gu, "$1")
    .replace(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/gu, "$1年$2月$3日");
}

/** 「月末」「来月の5日」を年月日に直す。ほかの日付の言い方はそのまま残す。 */
export function monthDates(text: string, today: string) {
  return plain(text).replace(/[今来]?月末|来月\d{1,2}日/gu, word => dateFor(word, today) ?? word);
}

/** 「来週の金曜の17時」のような日付のある言い方をそのままの語で返す。時刻だけのものは入らない。 */
export function datedWords(text: string) {
  return [...plain(text).matchAll(moment)].flatMap(match => match[1] ? [match[0]] : []);
}

export function hasMoment(text: string) {
  return plain(text).search(moment) >= 0;
}

/** 日付と時刻の言い方を除いた残り。 */
export function withoutMoments(text: string) {
  return plain(text).replace(moment, "");
}

function fieldAt(before: string, after: string): Field | undefined {
  if (before.endsWith("から") && /^まで(?!に)/u.test(after)) return;
  const due = /(?:締め?切り?|期限|納期|提出日)(?:は|が|を|って)?$/u.test(before)
    || /^(?:まで(?:に|です|で決定|$)|(?:が|に|の)?(?:締め?切|期限|納期|必着)|に(?:出す|提出))/u.test(after);
  const start = /(?:開始|着手|始める時刻)(?:は|が|を)?$/u.test(before)
    || /^(?:から|でいい|に(?:始め|開始|着手|取りかか|やる))/u.test(after);
  if (due !== start) return due ? "dueAt" : "startAt";
}

function alternatives(text: string, moments: RegExpExecArray[]) {
  return moments.some((match, index) => {
    const next = moments[index + 1];
    return next && /^(?:か|または|又は|あるいは|もしくは|それとも|ないし)$/u.test(text.slice(match.index + match[0].length, next.index));
  });
}

function rejectTime(task: Decision, field: Field | undefined, reference: RegExpExecArray | undefined, today: string, zone: string) {
  const date = reference?.[1] && dateFor(reference[1], today);
  const clock = reference?.[2] ?? reference?.[3];
  const rejected = (at: number) => {
    const previous = localDate(at, zone);
    return (!date || previous === date) && (!clock || clockOn(previous, clock, zone) === at);
  };
  let day: string | undefined;
  for (const key of fields) {
    if ((field && key !== field) || (!field && !reference && task.last !== key)) continue;
    if (key === "dueAt") {
      for (const at of task.deadlines) if (rejected(at)) task.deadlines.delete(at);
    }
    const at = task[key];
    if (at == null || !rejected(at)) continue;
    task[key] = null;
    day = localDate(at, zone);
  }
  return day;
}

function mentions(title: string, text: string) {
  if (text.includes(title)) return true;
  const subject = title.replace(/を[^を]+$|作成$/u, "");
  if (!subject || subject === title) return false;
  return text.endsWith(subject) || ["を", "は", "の", "が"].some(p => text.includes(subject + p));
}

function otherSubject(text: string, first: RegExpExecArray | undefined) {
  if (event.test(text)) return true;
  if (!first) return false;
  const before = text.slice(0, first.index);
  const after = text.slice(first.index + first[0].length);
  return (/[はがのを]/u.test(before) && !/^(?:締め?切り?|期限|納期|提出日|開始|着手|始める時刻)[はがを]?$/u.test(before))
    || /^(?:までに|から).+[をがは]/u.test(after);
}

export function taskSpeech(replies: string[], titles: string[], today: string, zone: string) {
  const names = [...new Set(titles.map(compact).filter(Boolean))];
  const decisions = new Map<string, Decision>(names.map(name => [name, { cancelled: false, deadlines: new Set() }]));
  let current = names.length === 1 ? names[0] : undefined;
  const pending = new Set<string>();
  for (const reply of replies) {
    let day: string | undefined;
    const clauses = plain(reply)
      .replace(/(いや|やっぱり?|(?:じゃ|では)なく(?:て)?)[、,]/gu, "$1")
      .split(/[。!、,]|(?<=ので)|(?=(?:じゃ|では)なく)/u);
    for (const part of clauses) {
      if (!part) continue;
      const text = part.replace(correction, "");
      const corrected = text !== part;
      const heard = names.filter(name => mentions(name, text));
      // 「英語レポート」の話で「レポート」まで名指しされたことにしない。
      const named = heard.filter(name => mentions(name, heard.filter(other => other !== name && other.includes(name))
        .reduce((rest, other) => rest.replaceAll(other, ""), text)));
      if (named.length) {
        if (current && current !== named[0]) day = undefined;
        current = named.length === 1 ? named[0] : undefined;
        named.forEach(name => pending.add(name));
      }
      const moments = [...text.matchAll(moment)];
      if (!named.length && otherSubject(text, moments[0])) {
        current = undefined;
        day = undefined;
        pending.clear();
        continue;
      }
      const task = current && decisions.get(current);
      const field = asksDeadline.test(text) ? "dueAt" : startWord.test(text) ? "startAt" : undefined;
      const refusal = cancel.test(text) || unavailable.test(text);
      const uncertain = unclear.test(text) || /ごろ|頃|くらい|ぐらい|以降|以前|ほしくない/u.test(text) || alternatives(text, moments);
      if (current && task && refusal && !field && !moments.length && !/時間|時刻|その日|開始/u.test(text)
        && (cancel.test(text) || /やらない|しない/u.test(text))) {
        task.cancelled = true;
        pending.delete(current);
        continue;
      }
      if (task && (refusal || (corrected && (!moments.length || uncertain)))) {
        day = rejectTime(task, field, refusal ? moments[0] : undefined, today, zone) ?? day;
        continue;
      }
      if (uncertain) continue;
      for (const match of moments) {
        const [, date, time, standalone] = match;
        const hour = time ?? standalone;
        if (date) day = dateFor(date, today);
        if (!task || (!named.length && pending.size > 1 && !corrected)) continue;
        const before = text.slice(0, match.index);
        const after = text.slice(match.index + match[0].length);
        const role = fieldAt(before, after) ?? (corrected ? task.last : undefined);
        if (!role) continue;
        const previous = task[role];
        if (!day && corrected && previous) day = localDate(previous, zone);
        if (corrected) {
          task[role] = null;
          if (role === "dueAt") task.deadlines.clear();
        }
        if (!day || !z.iso.date().safeParse(day).success) continue;
        if (!hour && (role !== "dueAt" || /^(?:の)?(?:午前|午後|朝|昼|夕|夜|時)/u.test(after))) continue;
        const at = hour ? clockOn(day, hour, zone) : atLocal(day, endOfDay, zone);
        if (at === undefined) continue;
        if (role === "dueAt") task.deadlines.add(at);
        task[role] = !corrected && previous != null && previous !== at ? null : at;
        task.last = role;
        pending.clear();
      }
    }
  }
  return (title: string) => decisions.get(compact(title));
}

export function confirmedTime(value: string | null, spoken: number | null | undefined, zone: string, field: Field, previous?: string | null) {
  if (!value || spoken == null || (previous && Date.parse(previous) === spoken)) return null;
  const at = Date.parse(value);
  if (at === spoken) return value;
  if (field === "dueAt" && at === atLocal(localDate(spoken, zone), endOfDay, zone)) return localIso(spoken, zone);
  return null;
}
