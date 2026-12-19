import { planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { buildDayPlan, type CallPlanContext, type DayPlan } from "../day-plan";
import type { Db } from "../db";
import type { Env } from "../env";
import { placeKind, placeName } from "../memory-context";
import { axisBand, busyInterval, conditionRow, sleepNight, type PlanningTask } from "../models";
import { loadPlacementHabit, recordPlacements } from "../placements";
import { placementPreferences } from "./memories";
import { loadProfile } from "./profile";
import { listTasks } from "./tasks";

const planCondition = z.object({
  day: conditionRow.shape.day,
  level: conditionRow.shape.level.nullish(),
  score: conditionRow.shape.score.nullish(),
  sleep_band: axisBand.nullish(),
  recovery_band: axisBand.nullish(),
  schedule_band: axisBand.nullish(),
});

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
  /** 明日から `through`（その日を含む）までの予定。題名は要らない。今日から14日より先は切る。 */
  future: z.object({
    through: z.iso.date(),
    busy: busyInterval.array().max(500),
  }).optional(),
});
export type DayInput = z.infer<typeof dayInput>;

export async function todaysPlan(
  db: Db, env: Pick<Env, "TIME_ZONE">, userId: string, input: DayInput,
): Promise<{ plan: DayPlan; tasks: PlanningTask[] } & CallPlanContext> {
  const today = planDateFor(input.now, env.TIME_ZONE);
  const [profile, tasks, rows, habit, preferences] = await Promise.all([
    loadProfile(db, userId),
    listTasks(db, "status=eq.open"),
    db.select("fm_condition_daily", `select=day,level,score,sleep_band,recovery_band,schedule_band&day=eq.${today}&limit=1`, planCondition),
    loadPlacementHabit(db, today, env.TIME_ZONE),
    placementPreferences(db),
  ]);
  const condition = rows.find((row) => row.day === today && row.level != null && row.score != null);
  const bands = condition && { sleep: condition.sleep_band, recovery: condition.recovery_band, schedule: condition.schedule_band };
  const { currentWindow, taskQuestions, tomorrowStart, slotContext, deadlineRisks, ...plan } = await buildDayPlan({
    ...input, timeZone: env.TIME_ZONE, profile, tasks, level: condition?.level, score: condition?.score, habit,
    timePreferences: preferences.time, placePreferences: preferences.place,
    axes: bands && Object.values(bands).some((band) => band != null) ? bands : undefined,
  });
  return { plan, tasks, currentWindow, taskQuestions, tomorrowStart, slotContext, deadlineRisks };
}

export const plan = new Hono<AppEnv>()
  .post("/plan/today", zValidator("json", dayInput), async (c) => {
    const input = c.req.valid("json");
    const { plan: day, tasks } = await todaysPlan(c.var.db, c.env, c.var.user.userId, input);
    await recordPlacements(c.var.db, day, tasks, input.now);
    return c.json(day);
  });
