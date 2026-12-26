import { addDays, atLocal, localDate, localMinuteOfDay, planDayStart } from "@felsmata/rhythm";
import type { z } from "zod";
import type { commitment, routine } from "../memory/context-items";
import type { DayPlanInput } from "./day-plan";
import { MINUTE, type PreparedDay } from "./day-projection";
import type { Candidate, QuestionInput } from "./day-questions";
import { canQuoteTask, clockTime, subject } from "./question-text";
import type { TimePreference } from "./time-preferences";

export type LocalTime = z.infer<typeof commitment> | z.infer<typeof routine>;
export type TimeChange = { structured: LocalTime } | { preference: TimePreference["context"] };

function occurrences(value: LocalTime, day: PreparedDay) {
  if ("start" in value) return value.end ? [{ start: Date.parse(value.start), end: Date.parse(value.end) }] : [];
  const { date, timeZone, days } = day.engine;
  const { startMinute, endMinute, weekdays } = value;
  return [addDays(date, -1), ...days.map(d => d.date)].flatMap(d => {
    if (!weekdays.includes(new Date(d).getUTCDay() + 1)) return [];
    return [{ start: atLocal(d, startMinute, timeZone), end: atLocal(d, endMinute + (endMinute < startMinute ? 1440 : 0), timeZone) }];
  });
}

export function withTimeChange(input: DayPlanInput, change: TimeChange | undefined, day: PreparedDay): DayPlanInput {
  if (!change) return input;
  if ("preference" in change) {
    const preference = { context: change.preference, created_at: input.now };
    return { ...input, timePreferences: [preference, ...input.timePreferences ?? []] };
  }
  const tomorrow = planDayStart(addDays(day.today.date, 1), input.timeZone);
  const events = occurrences(change.structured, day).map(w => ({
    title: "", noTaskOnly: true, start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString(),
  }));
  const future = input.future;
  return {
    ...input,
    events: [...input.events, ...events.filter(e => Date.parse(e.start) < tomorrow && Date.parse(e.end) > day.engine.now)],
    future: future && { ...future, busy: [...future.busy, ...events.filter(e => Date.parse(e.end) > tomorrow)] },
  };
}

function repeated(weekdays: number[] | null) {
  return weekdays ? "毎週" + weekdays.map(d => "日月火水木金土"[d - 1]).join("・") + "曜の" : "毎日";
}

function spokenDay(date: string, today: string) {
  if (date === today) return "今日の";
  if (date === addDays(today, 1)) return "明日の";
  const [, month, day] = date.split("-");
  return String(Number(month)) + "月" + String(Number(day)) + "日の";
}

export function contextQuestions({ state, day }: QuestionInput): Candidate[] {
  const { now, timeZone } = day.engine;
  const today = localDate(now, timeZone);
  return state.pending.flatMap((item): Candidate[] => {
    if (item.status !== "pending" || !item.structured) return [];
    const contextId = item.id;
    let time: TimeChange;
    let when: string;
    let label: string;
    let expiresAt = item.expiresAt ? Date.parse(item.expiresAt) : undefined;
    if (item.kind === "preference" && item.structured.contextKind === "time") {
      const preference = item.structured.context;
      const load = preference.load === "heavy" ? "重い作業" : preference.load === "light" ? "軽い作業" : "作業";
      label = load + (preference.stance === "avoid" ? "を避ける" : "を優先する");
      when = `${repeated(preference.weekdays)}${clockTime(preference.startMinute)}から${clockTime(preference.endMinute)}は${label}`;
      time = { preference };
    } else if (item.kind === "commitment" || item.kind === "routine") {
      const slot = occurrences(item.structured, day).find(w => w.start > now);
      if (!slot) return [];
      const date = item.kind === "routine" ? repeated(item.structured.weekdays) : spokenDay(localDate(slot.start, timeZone), today);
      label = "この時間を空ける";
      when = `${date}${clockTime(localMinuteOfDay(slot.start, timeZone))}から${clockTime(localMinuteOfDay(slot.end, timeZone))}を空ける`;
      expiresAt = Math.min(expiresAt ?? Infinity, slot.start);
      time = { structured: item.structured };
    } else return [];
    return [{
      id: "context-" + contextId, contextId, topic: "context", expiresAt,
      text: canQuoteTask(item.statement) ? `${subject(item.statement)}と聞いたけど、${when}？` : `${when}？`,
      choices: [
        { id: "accept", label, effect: { context: { id: contextId, accept: true } }, time },
        { id: "decline", label: "このままにする", effect: { context: { id: contextId, accept: false } } },
      ],
    }];
  });
}

export function eveningQuestions({ day, decision }: QuestionInput): Candidate[] {
  const { now, date, timeZone } = day.engine;
  const from = atLocal(date, 17 * 60, timeZone);
  for (const window of day.today.free) {
    const start = Math.ceil(Math.max(window.start, from, now + 1) / (5 * MINUTE)) * 5 * MINUTE;
    const block = decision.blocks.find(b => b.start < window.end && b.end > start);
    if (!block) continue;
    const at = Math.max(start, Math.floor(block.start / (30 * MINUTE)) * 30 * MINUTE);
    const end = Math.min(window.end, at + 60 * MINUTE);
    if (end - at < 5 * MINUTE) continue;
    const range = `${clockTime(localMinuteOfDay(at, timeZone))}から${clockTime(localMinuteOfDay(end, timeZone))}`;
    const key = `${String(at)}-${String(end)}`;
    const structured = { start: new Date(at).toISOString(), end: new Date(end).toISOString() };
    return [{
      id: "evening-" + date, topic: "evening", expiresAt: at,
      text: `${range}に${subject(block.title)}を入れたけど、ほかに予定はある？`,
      choices: [
        { id: "busy-" + key, label: "予定がある", effect: {}, time: { structured } },
        { id: "free-" + key, label: "空いている", effect: {} },
      ],
    }];
  }
  return [];
}
