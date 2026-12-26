import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { planDateFor } from "@felsmata/rhythm";
import { AI_CONSENT_VERSION } from "../ai-consent";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import { HttpError } from "../http";
import { indexAfterSave } from "../memory-background";
import { captureNotes } from "../memory-notes";
import { axisBand, categoryRow, conditionRow, profileRow, type ProfileRow } from "../models";
import { schedulerFor } from "../scheduler";

export { AI_CONSENT_VERSION, hasAIConsent, hasStoredAIConsent } from "../ai-consent";

const source = z.enum(["oura", "apple"]);
const profilePatch = z.object({
  aiConsent: z.discriminatedUnion("enabled", [
    z.strictObject({ enabled: z.literal(true), version: z.literal(AI_CONSENT_VERSION) }),
    z.object({ enabled: z.literal(false) }),
  ]).optional(),
  displayName: z.string().trim().max(40).optional(),
  lifeContext: z.string().trim().max(400).optional(),
  bedtimeMinutes: z.number().int().min(1200).max(1680).optional(),
  wakeMinutes: z.number().int().min(240).max(720).optional(),
  morningCallMinutes: z.number().int().min(240).max(780).nullable().optional(),
  ringForCalls: z.boolean().optional(),
  morningCallAuto: z.boolean().optional(),
  eveningCallMinutes: z.number().int().min(1080).max(1560).nullable().optional(),
  eveningCallAuto: z.boolean().optional(),
  metricSources: z.object({ sleep: source, hrv: source, resting_heart_rate: source }).optional(),
  onboarded: z.literal(true).optional(),
  categories: z.array(z.object({
    name: z.string().trim().min(1).max(24),
    color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  })).max(8).optional(),
});

const axisScore = z.number().int().min(0).max(100).nullable();

/** 送られるのは点数と段階だけ。睡眠時間・心拍・HRV などの値は受け取らない。 */
const conditionInput = z.strictObject({
  score: z.number().int().min(0).max(100),
  level: z.enum(["low", "steady", "good"]),
  sleepScore: axisScore,
  recoveryScore: axisScore,
  scheduleScore: axisScore,
  sleepBand: axisBand.nullish(),
  recoveryBand: axisBand.nullish(),
  scheduleBand: axisBand.nullish(),
}).refine((input) => (input.sleepBand == null || input.sleepScore !== null)
  && (input.recoveryBand == null || input.recoveryScore !== null)
  && (input.scheduleBand == null || input.scheduleScore !== null), { error: "band_without_score" });

/** 本人の今日の目安。軸の点数・段階や実測値は含めない。 */
const todayRow = z.object({ score: z.number().int(), level: z.enum(["low", "steady", "good"]), updated_at: z.string() });

export async function loadProfile(db: Db, userId: string): Promise<ProfileRow> {
  const [existing] = await db.select("fm_profiles", "select=*", profileRow);
  if (existing) return existing;
  const [created] = await db.upsert("fm_profiles", "user_id", { user_id: userId }, profileRow);
  if (!created) throw new HttpError(502, "database_error");
  return created;
}

export function allowsAutomaticCalls(row: Pick<ProfileRow, "onboarded_at" | "ring_for_calls"> | undefined) {
  return row?.onboarded_at != null && row.ring_for_calls === true;
}

async function syncCallSettings(c: Context<AppEnv>, row: ProfileRow, at: number, syncAfterSave = false) {
  const enabled = allowsAutomaticCalls(row);
  const pendingOldDefault = row.ring_for_calls && !enabled;
  if (syncAfterSave || pendingOldDefault) {
    await schedulerFor(c.env, c.var.user.userId).setRingForCalls(enabled, at);
  }
  return { ...row, ring_for_calls: enabled };
}

async function saveProfile(c: Context<AppEnv>, patch: z.infer<typeof profilePatch>) {
  const db = c.var.db;
  const current = await loadProfile(db, c.var.user.userId);
  const firstCompletion = current.onboarded_at === null && patch.onboarded === true;
  const eveningAuto = patch.eveningCallAuto ?? (patch.eveningCallMinutes == null ? undefined : false);
  const at = Date.now();
  const now = new Date(at).toISOString();
  if (patch.ringForCalls === false) await schedulerFor(c.env, c.var.user.userId).setRingForCalls(false, at);
  const filter = `user_id=eq.${c.var.user.userId}`;
  const values = {
    ...(patch.aiConsent === undefined ? {} : {
      ai_consent_version: patch.aiConsent.enabled ? patch.aiConsent.version : null,
      ai_consent_at: patch.aiConsent.enabled ? now : null,
    }),
    ...(patch.displayName === undefined ? {} : { display_name: patch.displayName }),
    ...(patch.lifeContext === undefined ? {} : { life_context: patch.lifeContext }),
    ...(patch.bedtimeMinutes === undefined ? {} : { bedtime_minutes: patch.bedtimeMinutes }),
    ...(patch.wakeMinutes === undefined ? {} : { wake_minutes: patch.wakeMinutes }),
    ...(patch.ringForCalls === undefined ? {} : { ring_for_calls: patch.ringForCalls }),
    ...(patch.morningCallMinutes === undefined ? {} : { morning_call_minutes: patch.morningCallMinutes }),
    ...(patch.morningCallAuto === undefined ? {} : { morning_call_auto: patch.morningCallAuto }),
    ...(patch.eveningCallMinutes === undefined ? {} : { evening_call_minutes: patch.eveningCallMinutes }),
    ...(eveningAuto === undefined ? {} : { evening_call_auto: eveningAuto }),
    ...(patch.metricSources === undefined ? {} : { metric_sources: patch.metricSources }),
    updated_at: now,
  };
  let [updated] = await db.update("fm_profiles", firstCompletion ? `${filter}&onboarded_at=is.null` : filter,
    firstCompletion ? { onboarded_at: now, ring_for_calls: false, ...values } : values, profileRow);
  if (firstCompletion && !updated) {
    [updated] = await db.update("fm_profiles", `${filter}&onboarded_at=not.is.null`, values, profileRow);
  }
  if (!updated) throw new HttpError(502, "database_error");
  const profile = await syncCallSettings(c, updated, at, patch.ringForCalls ?? firstCompletion);
  if (patch.aiConsent?.enabled === false) await schedulerFor(c.env, c.var.user.userId).revokeAIConsent(at);
  if (patch.aiConsent?.enabled) indexAfterSave(c);
  if (patch.lifeContext !== undefined || patch.aiConsent?.enabled || firstCompletion) {
    await captureNotes(db, c.env, { source: "manual", profile });
  }
  if (patch.categories && patch.categories.length > 0) {
    await db.upsert("fm_categories", "user_id,name", patch.categories.map((category, position) => ({ ...category, position })), categoryRow);
  }
  const categories = await db.select("fm_categories", "select=*&order=position.asc", categoryRow);
  return { profile, categories };
}

export const profile = new Hono<AppEnv>()
  .get("/me", async (c) => {
    const db = c.var.db;
    const checkedAt = Date.now();
    const [me, categories] = await Promise.all([
      loadProfile(db, c.var.user.userId),
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
    ]);
    await captureNotes(db, c.env, { source: "manual", profile: me });
    return c.json({ profile: await syncCallSettings(c, me, checkedAt), categories });
  })
  .put("/me", zValidator("json", profilePatch), async (c) => {
    return c.json(await saveProfile(c, c.req.valid("json")));
  })
  .get("/condition", async (c) => {
    const days = await c.var.db.select("fm_condition_daily", "select=*&order=day.desc&limit=370", conditionRow);
    return c.json({ days });
  })
  .get("/condition/today", async (c) => {
    const day = planDateFor(new Date().toISOString(), c.env.TIME_ZONE);
    const [row] = await c.var.db.select("fm_condition_daily", `select=score,level,updated_at&day=eq.${day}`, todayRow);
    c.header("Cache-Control", "no-store");
    // updated_at は本人が直接書ける。WEB は ISO の時刻だけを読めるので、読めない行は記録が無い日と同じに返す。
    const readable = row && z.iso.datetime({ offset: true }).safeParse(row.updated_at).success ? row : undefined;
    return c.json({ day, level: readable?.level ?? null, score: readable?.score ?? null, updated_at: readable?.updated_at ?? null });
  })
  .put("/condition/:day", zValidator("param", z.object({ day: z.iso.date() })), zValidator("json", conditionInput), async (c) => {
    const input = c.req.valid("json");
    const [saved] = await c.var.db.upsert("fm_condition_daily", "user_id,day", {
      day: c.req.valid("param").day,
      score: input.score,
      level: input.level,
      sleep_score: input.sleepScore,
      recovery_score: input.recoveryScore,
      schedule_score: input.scheduleScore,
      sleep_band: input.sleepBand ?? null,
      recovery_band: input.recoveryBand ?? null,
      schedule_band: input.scheduleBand ?? null,
      updated_at: new Date().toISOString(),
    }, conditionRow);
    return c.json(saved);
  });
