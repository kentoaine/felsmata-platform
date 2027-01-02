import { addDays, planDateFor, planDayStart } from "@felsmata/rhythm";
import { z } from "zod";
import { hasAIConsent } from "../ai/ai-consent";
import { schedulerFor } from "../calls/scheduling/scheduler";
import { syncTaskContact } from "../calls/scheduling/task-contact";
import type { Db } from "../db";
import type { Env } from "../env";
import { contextFor } from "../memory/memory-search";
import { axisBand, conditionRow } from "../models";
import { callSettings, loadProfile } from "../profile-data";
import { loadEffortRatios } from "../tasks/action-works";
import { listTasks } from "../tasks/task-data";
import { loadQuestions } from "./day-answers";
import type { DayInput } from "./day-input";
import { buildDayPlan, type DayPlanInput } from "./day-plan";
import { prepareDay } from "./day-projection";
import { completedHeavyMinutes, loadPlacementHabit } from "./placements";
import { confirmedSame, counterpart, sameLink, type Counterpart, type SameLink } from "./same-work";
import { withTimeChange, type LocalTime } from "./time-questions";

const planCondition = z.object({
  day: conditionRow.shape.day,
  level: conditionRow.shape.level.nullish(),
  score: conditionRow.shape.score.nullish(),
  sleep_band: axisBand.nullish(),
  recovery_band: axisBand.nullish(),
  schedule_band: axisBand.nullish(),
});

async function loadCounterparts(db: Db, links: SameLink[], tasks: { id: string }[]) {
  const open = new Set(tasks.map(task => task.id));
  const ids = [...new Set(links.filter(confirmedSame).flatMap(link => [link.from_task, link.to_task]))]
    .filter(id => !open.has(id));
  const rows: Counterpart[] = [];
  if (!ids.length) return rows;
  const signal = AbortSignal.timeout(2500);
  for (let i = 0; i < ids.length; i += 100) {
    rows.push(...await db.select("fm_tasks", "select=id,status,completed_at,fm_task_nodes(id,done_at)"
      + `&fm_task_nodes.archived_at=is.null&id=in.(${ids.slice(i, i + 100).join(",")})&status=eq.done`, counterpart, signal));
  }
  return rows;
}

export async function loadDay(
  db: Db, env: Pick<Env, "TIME_ZONE">, userId: string, input: DayInput,
): Promise<DayPlanInput> {
  const today = planDateFor(input.now, env.TIME_ZONE);
  const [profile, tasks, rows, habit, preferences, ratios, questions, links, sameLinks] = await Promise.all([
    loadProfile(db, userId),
    listTasks(db, "status=eq.open"),
    input.omitCondition || input.capacity ? [] :
      db.select("fm_condition_daily", `select=day,level,score,sleep_band,recovery_band,schedule_band&day=eq.${today}&limit=1`, planCondition),
    loadPlacementHabit(db, Date.parse(input.now), env.TIME_ZONE),
    contextFor(db, { purpose: "plan" }),
    loadEffortRatios(db, AbortSignal.timeout(2500)).catch(() => new Map<string, number>()),
    loadQuestions(db, input.now).catch(() => undefined),
    db.selectAll("fm_group_task_links", `select=fm_task_id&user_id=eq.${userId}&order=fm_task_id.asc`,
      z.object({ fm_task_id: z.uuid() }), AbortSignal.timeout(2500)).catch(() => []),
    db.selectAll("fm_current_task_links", `select=${Object.keys(sameLink.shape).join(",")}&kind=eq.same&state=eq.confirmed&order=id`,
      sameLink, AbortSignal.timeout(2500)).catch(() => []),
  ]);
  const counterparts = await loadCounterparts(db, sameLinks, tasks).catch(() => []);
  if (!hasAIConsent(profile)) {
    delete input.places;
    for (const event of input.events) delete event.place;
  }
  const condition = rows.find((row) => row.day === today);
  const bands = condition && { sleep: condition.sleep_band, recovery: condition.recovery_band, schedule: condition.schedule_band };
  return {
    ...input, timeZone: env.TIME_ZONE, profile, tasks, level: condition?.level, score: condition?.score, habit, ratios, questions,
    sameLinks, counterparts, teamTaskIds: new Set(links.map(link => link.fm_task_id)),
    doneHeavyMinutesToday: input.capacity ? await completedHeavyMinutes(db, tasks, habit) : habit.doneHeavyMinutesToday,
    timePreferences: preferences.time, placePreferences: preferences.place,
    axes: bands && Object.values(bands).some((band) => band != null) ? bands : undefined,
  };
}

export async function assembleDay(input: DayPlanInput, structured?: LocalTime, purpose: "plan" | "call" = "plan") {
  const day = structured ? withTimeChange(input, { structured }, prepareDay(input)) : input;
  const { selection, slotContext, deadlineRisks, pausedTasks, ifResting, assignments, remainingActions, callProjection, ...plan } = await buildDayPlan(day, purpose);
  return {
    plan, selection, profile: input.profile, tasks: input.tasks, assignments, remainingActions, slotContext, deadlineRisks, pausedTasks, ifResting,
    ...(callProjection ? { callProjection } : {}),
  };
}

type PlanEnv = Pick<Env, "TIME_ZONE"> & Partial<Pick<Env, "CALL_SCHEDULER">>;

export async function syncContact(env: PlanEnv, userId: string, today: Awaited<ReturnType<typeof assembleDay>>, checkedAt: number) {
  const { CALL_SCHEDULER, TIME_ZONE } = env;
  if (!CALL_SCHEDULER) return;
  const { plan, profile } = today;
  const question = plan.decision.question;
  const { onboarded, ringForCalls } = callSettings(profile);
  const active = onboarded && ringForCalls && question?.contact && plan.date === planDateFor(new Date(checkedAt).toISOString(), TIME_ZONE);
  const until = active ? Math.min(question.expiresAt ?? Infinity, Date.parse(plan.windDownAt), planDayStart(addDays(plan.date, 1), TIME_ZONE)) : 0;
  await schedulerFor({ CALL_SCHEDULER }, userId).setQuestion(until, checkedAt);
}

export async function todaysPlan(db: Db, env: PlanEnv, userId: string, input: DayInput, purpose: "plan" | "call" = "plan") {
  const checkedAt = Date.now();
  const today = await assembleDay(await loadDay(db, env, userId, input), undefined, purpose);
  await syncContact(env, userId, today, checkedAt);
  const { profile, plan, tasks } = today;
  if (profile.onboarded_at && (profile.morning_call_minutes !== null || profile.evening_call_minutes !== null || tasks.some(task => task.planned_at))
    && plan.date === planDateFor(new Date(checkedAt).toISOString(), env.TIME_ZONE)) {
    await syncTaskContact(db, env, userId, { checkedAt, tasks });
  }
  return today;
}
