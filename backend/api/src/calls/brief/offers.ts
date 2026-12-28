import {
  localMinuteOfDay, projectWork, verifyDecision, withoutInterval, type EngineInput, type Placed,
} from "@felsmata/rhythm";
import type { CallProjection } from "../../planning/day-plan";
import { MINUTE } from "../../planning/day-projection";
import { clockTime } from "../../planning/question-text";
import { callOffer, type CallOffer } from "../call-offers";
import { when } from "../brain/call-brain-plan";

export interface CallEvent { start: number; end: number; title?: string }

export function eventName(event: CallEvent, timeZone: string) {
  return event.title ?? clockTime(localMinuteOfDay(event.start, timeZone)) + "からの予定";
}

const NOW = "今";
const STARTS_NOW_WITHIN = 5 * MINUTE;

function duration(time: string, minutes: number) {
  return time + "から" + String(minutes) + "分";
}

function startTime(start: number, engine: EngineInput) {
  return start - engine.now < STARTS_NOW_WITHIN ? NOW : when(start, engine).replace(/^今日/u, "");
}

export function recordedOffers(offers: CallOffer[], engine: EngineInput) {
  return offers.map(offer => ({
    ...offer, spoken: duration(startTime(Date.parse(offer.startAt), engine), offer.minutes),
  }));
}

export function spokenTime(start: number, end: number, time: string, timeZone: string,
  day: { dayStart: number; windDown: number }, events: readonly CallEvent[]) {
  const { dayStart, windDown } = day;
  const today = events.filter(e => e.start < windDown && e.end > dayStart && e.start < e.end);
  const open = today.reduce(withoutInterval, [{ start: dayStart, end: windDown }]);
  const busy = windDown - dayStart - open.reduce((sum, w) => sum + w.end - w.start, 0);
  const at = duration(time, (end - start) / MINUTE);
  if (time === NOW || busy < 120 * MINUTE) return at;
  const before = today.filter(e => e.end <= start).sort((a, b) => b.end - a.end || b.start - a.start)[0];
  const after = today.filter(e => e.start >= end).sort((a, b) => a.start - b.start || a.end - b.end)[0];
  const name = (event: CallEvent) => eventName(event, timeZone);
  if (before && after) return name(before) + "と" + name(after) + "の合間に、" + at;
  if (before) return name(before) + "のあと、" + at;
  return after ? name(after) + "の前、" + at : at;
}

export function offerFor(block: Placed, engine: EngineInput, source: CallOffer["source"], id: string, events: readonly CallEvent[]) {
  const { taskId, actionId, title, start, end } = block;
  const minutes = (end - start) / MINUTE;
  const day = engine.days.find(d => d.dayStart <= start && end <= d.windDown);
  if (!day || start < engine.now || (day.date !== engine.date && !engine.calendarChecked)) return;
  const spoken = spokenTime(start, end, startTime(start, engine), engine.timeZone, day, events);
  return callOffer.safeParse({ id, taskId, actionId, title, startAt: new Date(start).toISOString(), minutes, spoken, source }).data;
}

export function voiceOffer({ id, title, startAt, minutes, spoken, source }: CallOffer, task: string | undefined) {
  return { id, task, title, startAt, minutes, spoken, source };
}

export function verifiedProjection(source: CallProjection | undefined, evening: boolean): CallProjection | undefined {
  if (!source || verifyDecision(source.engine, source).length) return;
  if (!evening || !source.decision.blocks.length) return source;
  const days = source.engine.days.map((day, i) => i ? day : { ...day, free: [], freeMinutes: 0 });
  const engine = { ...source.engine, days, agreed: [] };
  const { decision, futureDecisions } = projectWork(engine);
  const revised = { engine, decision, futureDecisions };
  if (!verifyDecision(engine, revised).length) return revised;
}
