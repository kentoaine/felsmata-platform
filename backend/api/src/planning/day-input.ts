import { z } from "zod";
import { placeKind, placeName } from "../memory/memory-context";
import { busyInterval, capacitySignals, sleepNight } from "../models";

const mealMinute = z.number().int().min(0).max(1439);
/** 場所は種類と短い名前だけ。座標などほかの項目が来たら受け付けない。 */
export const placeTag = z.strictObject({ kind: placeKind, name: placeName.optional() });
const placeStay = z.strictObject({ start: busyInterval.shape.start, end: busyInterval.shape.end, ...placeTag.shape })
  .refine(({ start, end }) => Date.parse(start) < Date.parse(end));
export const dayInput = z.object({
  now: z.iso.datetime({ offset: true }),
  events: busyInterval.extend({ place: placeTag.optional() }).array().max(60),
  /** 空き時間に本人がいる場所。端末が現在地や登録した生活の流れから伝える。 */
  places: placeStay.array().max(48).optional(),
  sleep: sleepNight.array().max(21).default([]),
  offerRest: z.boolean().optional(),
  meals: z.object({
    breakfast: mealMinute.optional(),
    lunch: mealMinute.optional(),
    dinner: mealMinute.optional(),
  }).optional(),
  prepMinutes: z.number().int().min(0).max(180).optional(),
  /** 端末が「今日は抑える」と判断したときの印。理由は受け取らず、保存もしない。 */
  easeToday: z.boolean().optional(),
  capacity: capacitySignals.optional(),
  rest: z.enum(["usual", "short", "very_short", "unknown"]).optional(),
  omitCondition: z.boolean().optional(),
  easeForNow: z.boolean().optional(),
  dayStart: busyInterval.shape.start.optional(),
  tiredAt: busyInterval.shape.start.optional(),
  lighterUntil: busyInterval.shape.end.optional(),
  declined: z.strictObject({ actionId: z.uuid().toLowerCase(), until: busyInterval.shape.end }).array().optional(),
  /** 明日から `through`（その日を含む）までの時間帯。最長6週間。 */
  future: z.object({
    through: z.iso.date(),
    calendarChecked: z.boolean().optional(),
    busy: busyInterval.array().max(500),
  }).optional(),
});
export type DayInput = z.infer<typeof dayInput>;
