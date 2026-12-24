import { atLocal, localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { z } from "zod";
import { dateWord, spokenDate } from "./one-off-plan";
import { compact, spokenWindow, unclear } from "./placement-rule";
import { clockTime } from "./question-text";

export const asksDeadline = /いつまで|締め?切[り]?|期限|納期|提出日/u;

export function deadlineFrom(answer: string, now: number, timeZone: string, precision: "time" | "dayOrTime" = "time"): string | undefined {
  const text = compact(answer).replace(/(今週|来週)の/gu, "$1");
  if (unclear.test(text)) return;
  const iso = z.iso.datetime({ offset: true }).safeParse(text);
  if (iso.success) return new Date(iso.data).toISOString();
  const line = text.replace(/^(?:締め?切り?|期限|納期|提出日)(?:は|を|が)?/u, "")
    .replace(/(?:まで|に(?:決まった|変更(?:する)?|する|して)?|で(?:決定|確定)?|です)?[。!]?$/u, "")
    .replace(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/u, "$1年$2月$3日");
  const date = spokenDate(line, localDate(now, timeZone));
  if (!date || !z.iso.date().safeParse(date).success) return;
  const rest = line.replace(dateWord, "");
  if (precision === "dayOrTime" && (!rest || (rest === "日" && line.endsWith("曜日")))) return date;
  const at = clockOn(date, rest.replace(/^日?の?/u, ""), timeZone);
  if (at !== undefined) return new Date(at).toISOString();
}

export function clockOn(date: string, clock: string, timeZone: string) {
  if (!/^(?:午[前後]|朝|夜|深夜)?(?:[01]?\d|2[0-3])(?:時(?:半|[0-5]?\d分)?|:[0-5]\d)$/u.test(clock)) return;
  if (/^(?:午[前後]|朝|夜|深夜)(?:0[時:]|1[3-9]|2\d)|^(?:朝|午前|深夜|夜)12/u.test(clock)) return;
  const [minute] = spokenWindow(clock);
  if (minute === undefined || minute < 0) return;
  const at = atLocal(date, minute, timeZone);
  if (localDate(at, timeZone) !== date || localMinuteOfDay(at, timeZone) !== minute) return;
  return at;
}

export function deadlineLabel(at: number, timeZone: string, dateOnly = false) {
  const [year, month, day] = localDate(at, timeZone).split("-");
  const date = String(year) + "年" + String(Number(month)) + "月" + String(Number(day)) + "日";
  return dateOnly ? date : date + clockTime(localMinuteOfDay(at, timeZone));
}
