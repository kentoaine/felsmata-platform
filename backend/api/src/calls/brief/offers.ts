import {
  localMinuteOfDay, projectWork, verifyDecision, type EngineInput, type Placed,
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

export function offerFor(block: Placed, engine: EngineInput, source: CallOffer["source"], id: string) {
  const { taskId, actionId, title, start, end } = block;
  const minutes = (end - start) / MINUTE;
  const day = engine.days.find(d => d.dayStart <= start && end <= d.windDown);
  if (!day || start < engine.now || (day.date !== engine.date && !engine.calendarChecked)) return;
  const spoken = when(start, engine).replace(/^今日/u, "") + "から" + String(minutes) + "分";
  return callOffer.safeParse({ id, taskId, actionId, title, startAt: new Date(start).toISOString(), minutes, spoken, source }).data;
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
