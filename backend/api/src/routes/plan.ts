import { addDays, planDateFor, planDayStart } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { syncAgreedStarts } from "../agreed-starts";
import type { AppEnv } from "../auth";
import { loadEffortRatios } from "../action-works";
import { loadQuestions, replayTime, saveAnswer } from "../day-answers";
import { buildDayPlan, type DayPlanInput } from "../day-plan";
import { prepareDay } from "../day-projection";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory-background";
import { schedulerFor } from "../scheduler";
import { planChange } from "../question-text";
import { withTimeChange, type LocalTime } from "../time-questions";
import { placeKind, placeName } from "../memory-context";
import { axisBand, busyInterval, capacitySignals, conditionRow, sleepNight } from "../models";
import { completedHeavyMinutes, loadPlacementHabit, recordPlacements } from "../placements";
import { placementPreferences } from "./memories";
import { allowsAutomaticCalls, hasAIConsent, loadProfile } from "./profile";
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

async function loadDay(
  db: Db, env: Pick<Env, "TIME_ZONE">, userId: string, input: DayInput,
): Promise<DayPlanInput> {
  const today = planDateFor(input.now, env.TIME_ZONE);
  const [profile, tasks, rows, habit, preferences, ratios, questions, links] = await Promise.all([
    loadProfile(db, userId),
    listTasks(db, "status=eq.open"),
    input.omitCondition || input.capacity ? [] :
      db.select("fm_condition_daily", `select=day,level,score,sleep_band,recovery_band,schedule_band&day=eq.${today}&limit=1`, planCondition),
    loadPlacementHabit(db, Date.parse(input.now), env.TIME_ZONE),
    placementPreferences(db),
    loadEffortRatios(db, AbortSignal.timeout(2500)).catch(() => new Map<string, number>()),
    loadQuestions(db, input.now).catch(() => undefined),
    db.selectAll("fm_group_task_links", `select=fm_task_id&user_id=eq.${userId}&order=fm_task_id.asc`,
      z.object({ fm_task_id: z.uuid() }), AbortSignal.timeout(2500)).catch(() => []),
  ]);
  if (!hasAIConsent(profile)) {
    delete input.places;
    for (const event of input.events) delete event.place;
  }
  const condition = rows.find((row) => row.day === today);
  const bands = condition && { sleep: condition.sleep_band, recovery: condition.recovery_band, schedule: condition.schedule_band };
  return {
    ...input, timeZone: env.TIME_ZONE, profile, tasks, level: condition?.level, score: condition?.score, habit, ratios, questions,
    teamTaskIds: new Set(links.map(link => link.fm_task_id)),
    doneHeavyMinutesToday: input.capacity ? await completedHeavyMinutes(db, tasks, habit) : habit.doneHeavyMinutesToday,
    timePreferences: preferences.time, placePreferences: preferences.place,
    axes: bands && Object.values(bands).some((band) => band != null) ? bands : undefined,
  };
}

async function assemble(input: DayPlanInput, structured?: LocalTime, purpose: "plan" | "call" = "plan") {
  const day = structured ? withTimeChange(input, { structured }, prepareDay(input)) : input;
  const { selection, slotContext, deadlineRisks, pausedTasks, ifResting, assignments, callProjection, ...plan } = await buildDayPlan(day, purpose);
  return {
    plan, selection, profile: input.profile, tasks: input.tasks, assignments, slotContext, deadlineRisks, pausedTasks, ifResting,
    ...(callProjection ? { callProjection } : {}),
  };
}

type PlanEnv = Pick<Env, "TIME_ZONE"> & Partial<Pick<Env, "CALL_SCHEDULER">>;

async function syncContact(env: PlanEnv, userId: string, today: Awaited<ReturnType<typeof assemble>>, checkedAt: number) {
  const { CALL_SCHEDULER, TIME_ZONE } = env;
  if (!CALL_SCHEDULER) return;
  const { plan, profile } = today;
  const question = plan.decision.question;
  const active = allowsAutomaticCalls(profile) && question?.contact && plan.date === planDateFor(new Date(checkedAt).toISOString(), TIME_ZONE);
  const until = active ? Math.min(question.expiresAt ?? Infinity, Date.parse(plan.windDownAt), planDayStart(addDays(plan.date, 1), TIME_ZONE)) : 0;
  await schedulerFor({ CALL_SCHEDULER }, userId).setQuestion(until, checkedAt);
}

export async function todaysPlan(db: Db, env: PlanEnv, userId: string, input: DayInput, purpose: "plan" | "call" = "plan") {
  const checkedAt = Date.now();
  const today = await assemble(await loadDay(db, env, userId, input), undefined, purpose);
  await syncContact(env, userId, today, checkedAt);
  return today;
}

const answer = z.strictObject({ optionId: z.string().min(1).max(120), day: dayInput });

export const plan = new Hono<AppEnv>()
  .post("/plan/today", zValidator("json", dayInput), async (c) => {
    const input = c.req.valid("json");
    const today = await todaysPlan(c.var.db, c.env, c.var.user.userId, input);
    await recordPlacements(c.var.db, today, input.now);
    return c.json(today.plan);
  })
  .post("/questions/:id/answer", zValidator("json", answer), async c => {
    const { day, optionId } = c.req.valid("json");
    const { db, user } = c.var;
    const id = c.req.param("id");
    const checkedAt = Date.now();
    const input = await loadDay(db, c.env, user.userId, day);
    if (!input.questions) throw new HttpError(502, "database_error");
    const prior = input.questions.answered.get(id);
    if (prior) {
      const structured = await replayTime(db, id, optionId, prior);
      const today = await assemble(input, structured);
      await syncContact(c.env, user.userId, today, checkedAt);
      return c.json({ plan: today.plan, changed: "回答は反映済み。", structured });
    }
    const before = await assemble(input);
    const selected = before.selection;
    const choice = selected?.question.id === id && selected.choices.find(item => item.id === optionId);
    if (!choice) throw new HttpError(409, "question_changed");
    const result = await saveAnswer(db, id, choice, c.env);
    const structured = choice.time && "structured" in choice.time ? choice.time.structured : undefined;
    const appliedAt = Date.now();
    const after = await assemble(await loadDay(db, c.env, user.userId, day), structured);
    await syncContact(c.env, user.userId, after, appliedAt);
    if (result === "applied") {
      await recordPlacements(db, after, day.now);
      if (choice.effect.task?.planned_at === null) await syncAgreedStarts(db, c.env, user.userId);
      if (choice.time && "preference" in choice.time) indexAfterSave(c);
    }
    const changed = planChange(before.plan.decision, after.plan.decision, input).outcome;
    return c.json({ plan: after.plan, changed, structured });
  });
